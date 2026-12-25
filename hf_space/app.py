import os
import io
import re
import time
import wave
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
# Voice routing: the character (RVC model) decides the voice; the Edge neural
# voice underneath is only a neutral phonetic base chosen per language segment.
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

# Unambiguous Russian words (words shared with Ukrainian like "для", "тут", "там", "нас", "уже" are NOT here)
_RU_WORD_SET = {
    'что', 'это', 'как', 'его', 'её', 'она', 'они', 'нет', 'или', 'был', 'была', 'было', 'были',
    'очень', 'только', 'который', 'привет', 'пожалуйста', 'спасибо', 'меня', 'тебя', 'себя',
    'ещё', 'еще', 'почему', 'потому', 'когда', 'чтобы', 'можно', 'надо', 'есть', 'этот', 'эта',
    'эти', 'тот', 'ему', 'ей', 'их', 'всё', 'будет', 'будут', 'тоже', 'него', 'неё',
    'пошёл', 'пошел', 'дела', 'смешно',
}

# Unambiguous Ukrainian words (shared spellings like "сказали", "жили", "буду", "пошли" are NOT here)
_UK_WORD_SET = {
    'що', 'це', 'як', 'його', 'її', 'він', 'вона', 'вони', 'немає', 'або', 'був', 'була', 'було', 'були',
    'дуже', 'тільки', 'лише', 'який', 'яка', 'яке', 'які', 'привіт', 'дякую', 'ласка',
    'мене', 'тебе', 'себе', 'ще', 'чому', 'коли', 'щоб', 'можна', 'треба', 'є',
    'цей', 'ця', 'ці', 'йому', 'їй', 'їх', 'буде', 'будуть', 'пішов', 'пішла', 'пішли',
    'також', 'теж', 'нього', 'неї', 'але', 'чи', 'ось', 'десь', 'тепер', 'зараз', 'знову',
}

_WORD_RE = re.compile(r"[A-Za-zА-Яа-яЁёІіЇїЄєҐґ]+(?:['’ʼ][A-Za-zА-Яа-яЁёІіЇїЄєҐґ]+)*")
_RU_SPECIFIC_RE = re.compile(r'[ыэъёЫЭЪЁ]')
_UK_SPECIFIC_RE = re.compile(r'[іїєґІЇЄҐ]')

def _strip_word(word: str) -> str:
    return word.lower().strip('.,!?;:"()…-—–«»')

def word_lang(word: str, default_cyr: str = 'uk'):
    """Language of a single word/token: 'en', 'ru', 'uk' or None for punctuation/numbers.
    Unknown Cyrillic words fall back to default_cyr (the document's dominant Cyrillic language)."""
    w = _strip_word(word)
    lat = len(re.findall(r'[A-Za-z]', w))
    cyr = len(re.findall(r'[а-яёА-ЯЁіїєґІЇЄҐ]', w))
    if lat == 0 and cyr == 0:
        return None
    if lat >= cyr:
        return 'en'
    if _RU_SPECIFIC_RE.search(w) or w in _RU_WORD_SET:
        return 'ru'
    if _UK_SPECIFIC_RE.search(w) or w in _UK_WORD_SET:
        return 'uk'
    return default_cyr

def _text_script_score(text: str):
    """Count clearly-Russian and clearly-Ukrainian word markers in the text."""
    ru = uk = 0
    for m in _WORD_RE.finditer(text):
        w = m.group(0).lower()
        if _RU_SPECIFIC_RE.search(w):
            ru += 1
        elif _UK_SPECIFIC_RE.search(w):
            uk += 1
        elif w in _RU_WORD_SET:
            ru += 1
        elif w in _UK_WORD_SET:
            uk += 1
    return ru, uk

def detect_lang(text: str) -> str:
    """Dominant language of the whole text: 'en', 'ru' or 'uk'."""
    cyr = len(re.findall(r'[а-яёА-ЯЁіїєґІЇЄҐ]', text))
    lat = len(re.findall(r'[A-Za-z]', text))
    if cyr == 0:
        return 'en'
    if lat > cyr * 1.5:
        return 'en'
    ru, uk = _text_script_score(text)
    if ru > uk:
        return 'ru'
    if uk > ru:
        return 'uk'
    if _RU_SPECIFIC_RE.search(text) and not _UK_SPECIFIC_RE.search(text):
        return 'ru'
    return 'uk'

def split_lang_segments(text: str):
    """Split text into consecutive same-language segments so every language gets its own native voice.
    E.g. 'Hornet у кросівках' -> [('en', 'Hornet'), ('uk', 'у кросівках')]."""
    dom = detect_lang(text)
    default_cyr = dom if dom in ('ru', 'uk') else 'uk'
    tokens = re.findall(r'\S+\s*', text)
    segs = []
    cur_lang = None
    cur_text = ''
    for tok in tokens:
        lang = word_lang(tok.strip(), default_cyr)
        if lang is None or cur_lang is None:
            cur_text += tok
            if lang and cur_lang is None:
                cur_lang = lang
            continue
        if lang == cur_lang:
            cur_text += tok
        else:
            segs.append((cur_lang, cur_text.strip()))
            cur_lang, cur_text = lang, tok
    if cur_text.strip() and cur_lang:
        segs.append((cur_lang, cur_text.strip()))
    if not segs:
        segs = [(default_cyr, text)]
    # Too many tiny switches -> synthesizing each would be slow; fall back to one dominant language.
    if len(segs) > 8:
        total = {}
        for l, t in segs:
            total[l] = total.get(l, 0) + len(t)
        best = max(total, key=total.get)
        return [(best, text)]
    return segs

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

async def _edge_stream_retry(text: str, voice: str, attempts: int = 3, timeout: float = 15.0) -> bytes:
    last = None
    for i in range(attempts):
        try:
            data = await asyncio.wait_for(_edge_stream(text, voice), timeout=timeout)
            if data:
                return data
            last = RuntimeError("empty audio")
        except Exception as e:
            last = e
        await asyncio.sleep(0.4 * (i + 1))
    raise RuntimeError(f"edge-tts failed ({voice}): {last!r}")

def edge_synth_many(items) -> list:
    """Synthesize several (voice, text) pairs in parallel, preserving order."""
    if len(items) == 1:
        voice, text = items[0]
        return [asyncio.run(_edge_stream_retry(text, voice))]

    async def runner():
        tasks = [_edge_stream_retry(text, voice) for voice, text in items]
        return await asyncio.gather(*tasks)

    return asyncio.run(runner())

def mp3_list_to_wav(mp3_list) -> bytes:
    """Decode mp3 chunks to 48k mono PCM and join them into one WAV (short pause between chunks)."""
    pcm_chunks = []
    for mp3 in mp3_list:
        proc = subprocess.run(
            ['ffmpeg', '-hide_banner', '-loglevel', 'error', '-f', 'mp3', '-i', 'pipe:0',
             '-ar', str(SAMPLE_RATE), '-ac', '1', '-f', 's16le', 'pipe:1'],
            input=mp3, stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=30
        )
        if proc.returncode != 0 or len(proc.stdout) < 200:
            raise RuntimeError("ffmpeg mp3->pcm failed: " + proc.stderr.decode('utf-8', 'ignore')[:200])
        pcm_chunks.append(proc.stdout)
    pause = b'\x00\x00' * int(SAMPLE_RATE * 0.06)
    pcm = pause.join(pcm_chunks)
    buf = io.BytesIO()
    with wave.open(buf, 'wb') as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(SAMPLE_RATE)
        w.writeframes(pcm)
    return buf.getvalue()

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

    text = text.replace(',', ' - ')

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
    text = re.sub(r'\s+', ' ', text)

    # Remove characters that are not Cyrillic (including Ukrainian), keep only safe punctuation
    text = re.sub(r"[^а-яА-ЯёЁіІїЇєЄґҐ'’ʼ\s.,!?]", ' ', text)
    text = re.sub(r'\s+', ' ', text)

    out = text.strip()
    if out and out[-1] not in '.!?':
        out += '.'
    return out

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
LAST_ERROR = ""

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
    hash_str = hashlib.md5(f"v5_norm_{text}_{voice}".encode('utf-8')).hexdigest()
    return os.path.join(CACHE_DIR, f"{hash_str}.wav")

# --- Text normalisation for pronunciation (numbers/symbols read badly raw) ---
_NUM_WORDS_UK = {0:'нуль',1:'один',2:'два',3:'три',4:'чотири',5:"п'ять",6:'шість',7:'сім',8:'вісім',9:"дев'ять",10:'десять',11:'одинадцять',12:'дванадцять',13:'тринадцять',14:'чотирнадцять',15:"п'ятнадцять",16:'шістнадцять',17:'сімнадцять',18:'вісімнадцять',19:"дев'ятнадцять",20:'двадцять',30:'тридцять',40:'сорок',50:"п'ятдесят",60:'шістдесят',70:'сімдесят',80:'вісімдесят',90:"дев'яносто",100:'сто',200:'двісті',300:'триста',400:'чотириста',500:"п'ятсот",600:'шістсот',700:'сімсот',800:'вісімсот',900:"дев'ятсот"}
def _num_to_uk(n: int) -> str:
    if n in _NUM_WORDS_UK: return _NUM_WORDS_UK[n]
    if 21 <= n <= 99:
        tens, ones = divmod(n, 10)
        return _NUM_WORDS_UK.get(tens*10,'') + ((' ' + _NUM_WORDS_UK[ones]) if ones else '')
    if 100 < n < 1000:
        h, rest = divmod(n, 100)
        return _NUM_WORDS_UK.get(h*100,'') + ((' ' + _num_to_uk(rest)) if rest else '')
    return str(n)

def normalize_for_tts(text: str) -> str:
    """Expand bare numbers (when the text is mostly Ukrainian) and common
    abbreviations so voices read them naturally instead of digit-by-digit.
    Latin/English segments keep their digits (Edge handles them well)."""
    dom = detect_lang(text)
    if dom == 'uk':
        text = re.sub(r'(?<![\w.])\d{1,3}(?![\w.])', lambda m: _num_to_uk(int(m.group(0))), text)
        text = re.sub(r'\bт\.д\.', 'і так далі', text)
        text = re.sub(r'\bт\.п\.', 'тому подібне', text)
    text = text.replace('&', ' і ').replace('@', ' е́т ').replace('#', ' номер ')
    text = re.sub(r'\s+', ' ', text).strip()
    return text

def cleanup_cache(max_files: int = 400):
    """Keep the disk cache bounded: drop oldest files past the cap."""
    try:
        files = sorted(
            (os.path.join(CACHE_DIR, f) for f in os.listdir(CACHE_DIR) if f.endswith('.wav')),
            key=lambda fp: os.path.getmtime(fp))
        for fp in files[:max(0, len(files) - max_files)]:
            try: os.remove(fp)
            except OSError: pass
    except Exception:
        pass

def rvc_convert(base_wav: bytes, voice: str, rvc_model_path: str) -> bytes:
    global current_rvc_model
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
            # Character pitch shifts (f0up_key) tuned per voice
            pitch_map = {
                "spongebob": 12,
                "mita": 8,
                "optimus": -6,
                "megatron": -8,
                "silverhand": -4,
                "Zelenskyi": 0,
            }
            pitch = pitch_map.get(voice, 0)
            # protect_ab helps keep fricatives/plosives clear in singing-style models
            converter.set_params(f0method="rmvpe", f0up_key=pitch, index_rate=0.6, protect=0.35)
            converter.infer_file(input_path=temp_in, output_path=temp_out)
        if not os.path.exists(temp_out) or os.path.getsize(temp_out) < 200:
            return base_wav
        with open(temp_out, "rb") as f:
            return f.read()
    except Exception as rvc_e:
        global LAST_ERROR
        LAST_ERROR = traceback.format_exc()[-1200:]
        print(f"RVC conversion failed ({voice}), using base voice: {rvc_e!r}")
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
        "models_sizes": {n: os.path.getsize(os.path.join(RVC_MODELS_DIR, n)) for n in (os.listdir(RVC_MODELS_DIR) if os.path.exists(RVC_MODELS_DIR) else []) if n.endswith('.pth')},
        "last_error": LAST_ERROR,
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
    text = normalize_for_tts(text)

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

    # --- Base speech: Edge neural voices, one per language segment (uk / ru / en) ---
    voices = EDGE_FEMALE if voice in FEMALE_VOICES else EDGE_MALE
    segments = split_lang_segments(text)
    base_wav = None
    try:
        mp3_parts = edge_synth_many([(voices[l], t) for l, t in segments])
        base_wav = mp3_list_to_wav(mp3_parts)
    except Exception as edge_e:
        global LAST_ERROR
        LAST_ERROR = ('edge: ' + repr(edge_e) + '\n') + traceback.format_exc()[-1200:]
        print(f"edge-tts failed ({segments}), falling back to Silero: {edge_e!r}")

    # --- Fallback: Silero UA with transliteration ---
    if base_wav is None:
        try:
            base_wav = silero_wav(text, voice, is_rvc)
        except HTTPException:
            raise
        except Exception as sil_e:
            LAST_ERROR = traceback.format_exc()[-1200:]
            raise HTTPException(status_code=503, detail=f"TTS engines failed: {sil_e!r} | {LAST_ERROR[-400:]}")

    # --- Character voice: RVC model on top of the neutral base (always for character voices) ---
    if is_rvc:
        final_audio = rvc_convert(base_wav, voice, rvc_model_path)
    else:
        final_audio = base_wav

    with open(cache_path, "wb") as f:
        f.write(final_audio)
    cleanup_cache()
    return Response(content=final_audio, media_type="audio/wav")