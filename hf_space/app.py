import os
import io
import re
import time
import asyncio
import hashlib
import shutil
import threading
import traceback
import subprocess
import numpy as np
import torch
import soundfile as sf
from fastapi import FastAPI, Response, HTTPException
from fastapi.middleware.cors import CORSMiddleware

# Fix PyTorch 2.6+ compatibility: torch.load defaults to weights_only=True,
# but fairseq (used by RVC/hubert) needs weights_only=False to load checkpoints.
_original_torch_load = torch.load
def _patched_torch_load(*args, **kwargs):
    if 'weights_only' not in kwargs:
        kwargs['weights_only'] = False
    return _original_torch_load(*args, **kwargs)
torch.load = _patched_torch_load

app = FastAPI()

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)

# Monkey-patch scipy.io.wavfile.write BEFORE rvc_python imports it
# rvc-python 0.1.5 has a bug: infer_file passes a tuple to wavfile.write
import scipy.io.wavfile as _wavfile
_original_wavfile_write = _wavfile.write
def _patched_wavfile_write(filename, rate, data):
    if isinstance(data, tuple):
        for item in data:
            if isinstance(item, np.ndarray):
                data = item
                break
        if isinstance(data, tuple):
            if len(data) >= 2 and isinstance(data[1], np.ndarray):
                data = data[1]
            elif len(data) >= 1 and isinstance(data[0], np.ndarray):
                data = data[0]
    if data is None or isinstance(data, tuple):
        raise ValueError(f"Cannot write audio: data is {type(data)}")
    _original_wavfile_write(filename, rate, data)
_wavfile.write = _patched_wavfile_write

device = torch.device('cpu')
torch.set_num_threads(4)
SAMPLE_RATE = 48000

# ---------------------------------------------------------------------------
# 1) Primary engine: Microsoft Edge neural voices (uk / ru / en)
#    Correct native pronunciation for Ukrainian, Russian and English text.
# ---------------------------------------------------------------------------
EDGE_MALE = {
    'uk': 'uk-UA-OstapNeural',
    'ru': 'ru-RU-DmitryNeural',
    'en': 'en-US-GuyNeural',
}
EDGE_FEMALE = {
    'uk': 'uk-UA-PolinaNeural',
    'ru': 'ru-RU-SvetlanaNeural',
    'en': 'en-US-AriaNeural',
}
FEMALE_VOICES = {'mita'}

_RU_WORDS = re.compile(
    r'\b(что|это|как|его|она|они|нет|для|или|уже|был|была|было|очень|только|который|привет|пожалуйста|спасибо|меня|тебя|себя|ещё|еще|почему|потому|когда|чтобы|можно|надо|есть|тут|там)\b',
    re.IGNORECASE,
)

def detect_lang(text: str) -> str:
    cyr = len(re.findall(r'[а-яёА-ЯЁіїєґІЇЄҐ]', text))
    lat = len(re.findall(r'[A-Za-z]', text))
    if cyr == 0:
        return 'en'
    if lat > cyr * 1.5:
        return 'en'
    if re.search(r'[ыэъёЫЭЪЁ]', text) or _RU_WORDS.search(text):
        return 'ru'
    return 'uk'

async def _edge_stream(text: str, voice: str) -> bytes:
    import edge_tts
    data = bytearray()
    communicate = edge_tts.Communicate(text, voice)
    async for chunk in communicate.stream():
        if chunk.get("type") == "audio":
            data.extend(chunk["data"])
    return bytes(data)

async def _edge_stream_with_timeout(text: str, voice: str, timeout: float = 10.0) -> bytes:
    return await asyncio.wait_for(_edge_stream(text, voice), timeout=timeout)

def edge_synth_mp3(text: str, voice: str, attempts: int = 2) -> bytes:
    last = ""
    for i in range(attempts):
        try:
            mp3 = asyncio.run(_edge_stream_with_timeout(text, voice))
            if mp3:
                return mp3
            last = "empty audio"
        except Exception as e:
            last = repr(e)
        time.sleep(0.4 * (i + 1))
    raise RuntimeError(f"edge-tts failed: {last}")

def mp3_to_wav(mp3: bytes) -> bytes:
    proc = subprocess.run(
        ['ffmpeg', '-hide_banner', '-loglevel', 'error', '-f', 'mp3', '-i', 'pipe:0',
         '-ar', str(SAMPLE_RATE), '-ac', '1', '-f', 'wav', 'pipe:1'],
        input=mp3, stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=30
    )
    if proc.returncode != 0 or len(proc.stdout) < 200:
        raise RuntimeError("ffmpeg mp3->wav failed: " + proc.stderr.decode('utf-8', 'ignore')[:200])
    return proc.stdout

# ---------------------------------------------------------------------------
# 2) Fallback engine: Silero UA (lazy, never crashes the app at import time)
# ---------------------------------------------------------------------------
silero_model = None
silero_error = ""
silero_lock = threading.Lock()

def get_silero():
    global silero_model, silero_error
    if silero_model is not None:
        return silero_model
    with silero_lock:
        if silero_model is not None:
            return silero_model
        try:
            # skip_validation avoids the anonymous api.github.com fork check that
            # fails with rate-limit / KeyError('Authorization') on shared hosts.
            model, _ = torch.hub.load(
                repo_or_dir='snakers4/silero-models',
                model='silero_tts',
                language='ua',
                speaker='v4_ua',
                trust_repo=True,
                skip_validation=True,
            )
            model.to(device)
            silero_model = model
            return model
        except Exception:
            silero_error = traceback.format_exc()
            print(f"Silero load failed:\n{silero_error}")
            return None

def preprocess_text(text: str) -> str:
    # Map common English letters to Cyrillic so spam like "asasas" or "ssss" can be read
    en_to_cyr = {
        'a': 'а', 'b': 'б', 'c': 'с', 'd': 'д', 'e': 'е', 'f': 'ф', 'g': 'г', 'h': 'х',
        'i': 'і', 'j': 'дж', 'k': 'к', 'l': 'л', 'm': 'м', 'n': 'н', 'o': 'о', 'p': 'п',
        'q': 'к', 'r': 'р', 's': 'с', 't': 'т', 'u': 'у', 'v': 'в', 'w': 'в', 'x': 'кс',
        'y': 'й', 'z': 'з',
        'A': 'А', 'B': 'Б', 'C': 'С', 'D': 'Д', 'E': 'Е', 'F': 'Ф', 'G': 'Г', 'H': 'Х',
        'I': 'І', 'J': 'Дж', 'K': 'К', 'L': 'Л', 'M': 'М', 'N': 'Н', 'O': 'О', 'P': 'П',
        'Q': 'К', 'R': 'Р', 'S': 'С', 'T': 'Т', 'U': 'У', 'V': 'В', 'W': 'В', 'X': 'Кс',
        'Y': 'Й', 'Z': 'З'
    }
    for eng, cyr in en_to_cyr.items():
        text = text.replace(eng, cyr)

    # Increase pause durations
    text = text.replace(',', ' - ')
    text = text.replace('.', '... ')

    # 1. Process long vowels to avoid glitches and stretch the sound (e.g., аааа -> а-а-а)
    def stretch_vowels(match):
        vowel = match.group(1)
        return '-'.join([vowel] * min(len(match.group(0)), 4))

    text = re.sub(r'([аеєиіїоуюяАЕЄИІЇОУЮЯ])\1{2,}', stretch_vowels, text)

    # 2. Shrink repeating consonants to max 3 so it doesn't break TTS
    def shrink_consonants(match):
        cons = match.group(1)
        return cons * 3

    text = re.sub(r'([бвгґджзйклмнпрстфхцчшщБВГҐДЖЗЙКЛМНПРСТФХЦЧШЩ])\1{2,}', shrink_consonants, text)

    # Convert common numbers to words (Silero UA drops digits)
    num_to_word = {
        '0': 'нуль ', '1': 'один ', '2': 'два ', '3': 'три ', '4': 'чотири ',
        '5': "п'ять ", '6': 'шість ', '7': 'сім ', '8': 'вісім ', '9': "дев'ять "
    }
    for digit, word in num_to_word.items():
        text = text.replace(digit, word)

    # Add longer pauses for punctuation
    text = text.replace('.', ' ... ')
    text = text.replace(',', ' - ')
    text = text.replace('!', ' !!! ')
    text = text.replace('?', ' ??? ')

    # Remove characters that are not Cyrillic (including Ukrainian), or punctuation
    text = re.sub(r'[^а-яА-ЯёЁіІїЇєЄґҐ\s.,!?+\-:*()"]', '', text)

    return text.strip()

def silero_wav(text: str, voice: str, is_rvc: bool) -> bytes:
    model = get_silero()
    if model is None:
        raise HTTPException(status_code=500, detail=f"TTS engines unavailable. Silero: {silero_error}")
    cleaned = preprocess_text(text)
    if not cleaned:
        silence = np.zeros(SAMPLE_RATE, dtype=np.float32)
        buffer = io.BytesIO()
        sf.write(buffer, silence, SAMPLE_RATE, format='WAV')
        return buffer.getvalue()
    base_voice = 'mykyta'
    if not is_rvc and voice in ('mykyta', 'tetiana'):
        base_voice = voice
    audio_tensor = model.apply_tts(
        text=cleaned,
        speaker=base_voice,
        sample_rate=SAMPLE_RATE,
        put_accent=True,
        put_yo=True,
    )
    audio_data = audio_tensor.numpy()
    buffer = io.BytesIO()
    sf.write(buffer, audio_data, SAMPLE_RATE, format='WAV')
    return buffer.getvalue()

# ---------------------------------------------------------------------------
# 3) Optional RVC character voice conversion on top of the base speech
# ---------------------------------------------------------------------------
rvc_lock = threading.Lock()
current_rvc_model = None
rvc_converter = None
RVC_AVAILABLE = True
RVC_ERROR = ""

RVC_MODELS_DIR = "rvc_models"
if not os.path.exists(RVC_MODELS_DIR):
    os.makedirs(RVC_MODELS_DIR)

CACHE_DIR = "audio_cache"
if not os.path.exists(CACHE_DIR):
    os.makedirs(CACHE_DIR)

def get_rvc_converter():
    global rvc_converter, RVC_AVAILABLE, RVC_ERROR
    if rvc_converter is not None:
        return rvc_converter
    try:
        from rvc_python.infer import RVCInference
        rvc_converter = RVCInference(models_dir=RVC_MODELS_DIR)
        return rvc_converter
    except Exception:
        RVC_ERROR = traceback.format_exc()
        RVC_AVAILABLE = False
        print(f"Failed to initialize RVCInference: {RVC_ERROR}")
        return None

def get_cache_path(text: str, voice: str) -> str:
    hash_str = hashlib.md5(f"v2_{text}_{voice}".encode('utf-8')).hexdigest()
    return os.path.join(CACHE_DIR, f"{hash_str}.wav")

def rvc_convert(base_wav: bytes, voice: str, rvc_model_path: str) -> bytes:
    converter = get_rvc_converter()
    if converter is None:
        return base_wav
    temp_in = f"temp_{voice}_in.wav"
    temp_out = f"temp_{voice}_out.wav"
    with open(temp_in, "wb") as f:
        f.write(base_wav)
    try:
        with rvc_lock:
            try:
                if current_rvc_model != rvc_model_path:
                    converter.load_model(rvc_model_path)
                    current_rvc_model = rvc_model_path
            except RuntimeError as e:
                if "size mismatch" in str(e):
                    converter.load_model(rvc_model_path, version="v1")
                    current_rvc_model = rvc_model_path
                else:
                    raise
            pitch = 0
            if voice in ("mita", "spongebob"):
                pitch = 12
            elif voice == "optimus":
                pitch = -6
            converter.set_params(f0method="rmvpe", f0up_key=pitch)
            converter.infer_file(input_path=temp_in, output_path=temp_out)
        if not os.path.exists(temp_out) or os.path.getsize(temp_out) < 200:
            return base_wav
        with open(temp_out, "rb") as f:
            return f.read()
    except Exception as rvc_e:
        print(f"RVC conversion failed, using base voice: {rvc_e}")
        return base_wav
    finally:
        for p in (temp_in, temp_out):
            try:
                if os.path.exists(p):
                    os.remove(p)
            except OSError:
                pass

# ---------------------------------------------------------------------------
# HTTP API
# ---------------------------------------------------------------------------
@app.get("/")
def read_root():
    return {"status": "ok", "message": "Chepuha TTS Server running on Hugging Face Spaces"}

@app.get("/debug")
def debug_info():
    packages = []
    try:
        import pkg_resources
        packages = [f"{d.project_name}=={d.version}" for d in pkg_resources.working_set
                    if 'rvc' in d.project_name.lower() or 'edge' in d.project_name.lower() or 'scipy' in d.project_name.lower()]
    except Exception:
        pass
    edge_ok = True
    try:
        import edge_tts  # noqa: F401
    except Exception:
        edge_ok = False
    return {
        "RVC_AVAILABLE": RVC_AVAILABLE,
        "RVC_ERROR": RVC_ERROR,
        "edge_tts": edge_ok,
        "ffmpeg": shutil.which("ffmpeg") or "",
        "silero_loaded": silero_model is not None,
        "silero_error": silero_error[-400:],
        "models_dir": RVC_MODELS_DIR,
        "models_files": os.listdir(RVC_MODELS_DIR) if os.path.exists(RVC_MODELS_DIR) else [],
        "packages": packages,
    }

from pydantic import BaseModel

class TTSRequest(BaseModel):
    text: str
    voice: str = 'mykyta'

@app.post("/tts")
def tts_post(req: TTSRequest):
    return tts_logic(req.text, req.voice)

@app.get("/tts")
def tts_get(text: str, voice: str = 'mykyta'):
    return tts_logic(text, voice)

def tts_logic(text: str, voice: str):
    if not text or not text.strip():
        raise HTTPException(status_code=400, detail="Text is required")

    text = re.sub(r'<[^>]*>', ' ', text)
    text = text.replace('...', '…').strip()
    if len(text) > 800:
        text = text[:800]
        last_punct = max(text.rfind('.'), text.rfind('!'), text.rfind('?'), text.rfind('…'), text.rfind(' '))
        if last_punct > 400:
            text = text[:last_punct]
    text = text.replace('…', ' ... ').strip()

    if not text:
        silence = np.zeros(SAMPLE_RATE, dtype=np.float32)
        buffer = io.BytesIO()
        sf.write(buffer, silence, SAMPLE_RATE, format='WAV')
        return Response(content=buffer.getvalue(), media_type="audio/wav")

    cache_path = get_cache_path(text, voice)
    if os.path.exists(cache_path):
        with open(cache_path, "rb") as f:
            return Response(content=f.read(), media_type="audio/wav")

    rvc_model_path = os.path.join(RVC_MODELS_DIR, f"{voice}.pth")
    is_rvc = os.path.exists(rvc_model_path)

    # --- Base speech: Edge neural voice in the detected language ---
    lang = detect_lang(text)
    edge_voice = (EDGE_FEMALE if voice in FEMALE_VOICES else EDGE_MALE)[lang]
    base_wav = None
    try:
        mp3 = edge_synth_mp3(text, edge_voice)
        base_wav = mp3_to_wav(mp3)
    except Exception as edge_e:
        print(f"edge-tts failed ({edge_voice}), falling back to Silero: {edge_e}")

    # --- Fallback: Silero UA with transliteration ---
    if base_wav is None:
        base_wav = silero_wav(text, voice, is_rvc)

    # --- Optional: character voice conversion ---
    if is_rvc and RVC_AVAILABLE:
        final_audio = rvc_convert(base_wav, voice, rvc_model_path)
    else:
        final_audio = base_wav

    with open(cache_path, "wb") as f:
        f.write(final_audio)
    return Response(content=final_audio, media_type="audio/wav")
