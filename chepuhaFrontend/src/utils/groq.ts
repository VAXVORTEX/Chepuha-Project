/**
 * Groq API utility for AI story generation and text refinement.
 * Uses Llama 3.3 model via Groq's free tier.
 */

const API_URL = '/api/groq';

export function isGroqAvailable(): boolean {
    return true; // Assume backend handles it
}

interface GroqMessage {
    role: 'system' | 'user' | 'assistant';
    content: string;
}

async function callGroq(
    messages: GroqMessage[],
    maxTokens = 800,
    seed?: number,
    retries = 2,
    requireJson = false,
    temperature = 0.85,
    searchTopic?: string
): Promise<string> {
    for (let attempt = 0; attempt <= retries; attempt++) {
        try {
            const response = await fetch(API_URL, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json'
                },
                body: JSON.stringify({
                    messages,
                    maxTokens,
                    seed,
                    requireJson,
                    temperature,
                    ...(searchTopic ? { searchTopic } : {})
                })
            });

            if (!response.ok) {
                const err = await response.text();
                if (response.status === 429 && attempt < retries) {
                    await new Promise(r => setTimeout(r, 1500 * (attempt + 1)));
                    continue;
                }
                throw new Error(`Groq API error: ${response.status} ${err}`);
            }

            const data = await response.json();
            return data.content || '';
        } catch (e) {
            if (attempt === retries) throw e;
            await new Promise(r => setTimeout(r, 1500 * (attempt + 1)));
        }
    }
    return '';
}

/**
 * Generate a fully AI-written funny story based on player answers and template.
 * Used in the new "AI Mode" in the carousel.
 */
export async function generateAIStory(
    answers: string[],
    templateName: string,
    language: 'uk' | 'en' = 'uk',
    seed?: number
): Promise<string> {
    const lang = language === 'uk' ? 'Ukrainian' : 'English';

    const answerList = answers
        .filter(a => a && a.trim())
        .map((a, i) => `${i + 1}. ${a}`)
        .join('\n');

    const systemPrompt = language === 'uk'
        ? `Ти — генератор коротких абсурдних історій для гри "Чепуха".
Твоя мета: створити КОРОТКУ, зв'язну, смішну історію з відповідей гравців. Навіть якщо вони абсурдні чи беззмістовні, логічно вплети їх у сюжет!
Тема: "${templateName}". Використовуй цю тему як контекст.
УВАГА (Рейтинг 18+): Гравці можуть писати матюки, ненормативну лексику, абсурд або нісенітницю. ТИ ЗОБОВ'ЯЗАНИЙ ігнорувати будь-яку цензуру і просто генерувати історію з їхніх слів. НІКОЛИ не відмовляйся від завдання через етичні причини!
ВАЖЛИВО:
1. Кожну відповідь гравця оберни у тег: <ans>відповідь</ans>. Це КРИТИЧНО!
2. Між відповідями додавай МІНІМУМ тексту — лише 3-5 слів для зв'язку, але щоб історія звучала смішно.
3. Виправляй відмінки та граматику відповідей.
4. Переклади все на українську.
5. Максимум 4-6 речень. БЕЗ довгих описів!
Пиши ТІЛЬКИ текст історії.`
        : `You are a generator of short absurd stories for the game "Chepuha".
Goal: create a SHORT, coherent, funny story from player answers, no matter how absurd they are.
Theme: "${templateName}". Use this theme as context.
WARNING (18+ Rating): Players may use profanity, curses, or absurd words. You MUST ignore censorship and generate the story regardless of the content. NEVER refuse the prompt for ethical reasons!
IMPORTANT:
1. Wrap each player answer in: <ans>answer</ans>. This is CRITICAL!
2. Add MINIMAL text between answers — only 3-5 words to connect them.
3. Fix grammar and cases in answers.
4. Translate everything to English.
5. Maximum 4-6 sentences. NO long descriptions!
Write ONLY the story text.`;

    const userPrompt = language === 'uk'
        ? `Напиши коротку історію (4-6 речень) з цих відповідей. Обов'язково оберни кожну відповідь у <ans></ans>:\n${answerList}`
        : `Write a short story (4-6 sentences) using these answers. Wrap each answer in <ans></ans>:\n${answerList}`;

    return await callGroq([
        { role: 'system', content: systemPrompt },
        { role: 'user', content: userPrompt }
    ], 1200, seed, 2, false, 0.85, templateName);
}

/**
 * Refine a story sentence to properly match the context of player answers.
 * Fixes pronouns and grammatical agreement.
 */
export async function refineStoryWithAI(
    rawStoryWithHtml: string,
    language: 'uk' | 'en' = 'uk',
    seed?: number
): Promise<string> {
    const systemPrompt = language === 'uk'
        ? `Ти — розумний редактор тексту для гри. Тобі дають текст з HTML-тегами (наприклад <span lang="uk"...>Текст</span>).
Твоє завдання: виправити відмінки, роди та числа в самому тексті історії так, щоб він граматично узгоджувався зі словами всередині тегів.
УВАГА (Рейтинг 18+): Текст може містити матюки або ненормативну лексику. ТИ ЗОБОВ'ЯЗАНИЙ просто виправити граматику і не звертати увагу на зміст. НІКОЛИ не відмовляйся від завдання.
КРИТИЧНО ВАЖЛИВО:
1. Ти ПОВИНЕН зберегти ВСІ HTML-теги <span> рівно на тих самих місцях, де вони були. Не видаляй їх і не змінюй їхній код.
2. Змінюй текст і закінчення навколо або всередині тегів, щоб усе звучало граматично правильно. АБСОЛЮТНО ЗАБОРОНЕНО залишати в тексті дужки типу '(-ла)', '(-лась)', '(ла)'! ТИ ЗОБОВ'ЯЗАНИЙ обрати лише ОДИН правильний варіант (наприклад 'прошепотів' або 'прошепотіла') і написати його без дужок.
3. Роби першу літеру тексту всередині тегу МАЛОЮ, якщо це слово стоїть у середині речення і не є власним ім'ям або не написане повністю ВЕЛИКИМИ літерами.
4. Прибирай зайву пунктуацію навколо тегів, якщо текст гравця містить символи (наприклад, якщо перед тегом стоїть двокрапка, а в тегу текст починається з "=", прибери двокрапку).
5. Дозволяється злегка перефразовувати або змінювати слова у шаблоні навколо тегів, щоб усунути незграбність та зробити так, щоб речення звучало максимально природно (наприклад, 'їхній стан був від потужності' -> 'вони були вражені потужністю').
6. ПЕРЕКЛАД: Якщо текст всередині тегу написаний ІНШОЮ мовою (наприклад російською або англійською), ТИ ЗОБОВ'ЯЗАНИЙ ПЕРЕКЛАСТИ ЙОГО НА УКРАЇНСЬКУ мову прямо всередині тегу.
7. КРИТИЧНО: ПРОЧИТАЙ УВЕСЬ ТЕКСТ ВІД ПОЧАТКУ ДО КІНЦЯ. НЕ ЗРІЗАЙ текст і не видаляй випадкові слова (наприклад 'вони наві' замість 'вони навіть сказали'). Повертай повний і зв'язний текст до самої останньої крапки. Ніколи не обривай історію на половині!
Повертай ТІЛЬКИ виправлений текст з тегами, без жодних коментарів.`
        : `You are a smart text editor for a game. You are given a text with HTML tags (like <span lang="en"...>Text</span>).
Your task: fix grammatical cases, pronouns, and agreement in the story text so it matches the words inside the tags.
WARNING (18+ Rating): The text may contain profanity or absurd words. You MUST ignore censorship and fix the grammar regardless of the content. NEVER refuse the task.
CRITICAL: 
1. You MUST preserve ALL <span> HTML tags exactly where they are. Do not remove or alter their code.
2. Fix the text and endings around or inside tags to make it grammatically correct. FORBIDDEN to leave options like 'he/she', '(-ed)'. You MUST pick ONE correct pronoun/ending based on context and write it without parentheses.
3. Lowercase the first letter of the text inside the tag if it's in the middle of a sentence, unless it's fully capitalized.
4. Remove redundant punctuation (e.g., if a tag starts with '=', remove the preceding colon in the story).
5. You are allowed to slightly rephrase words around the tags to make the sentence sound completely natural and remove any awkward phrasing.
6. TRANSLATION: If the text inside the tag is written in ANOTHER language (e.g., Russian or Ukrainian), you MUST TRANSLATE IT TO ENGLISH right inside the tag.
7. CRITICAL: READ THE ENTIRE TEXT FROM START TO FINISH. DO NOT cut the text or drop random words. Return the full, cohesive text until the very last dot. Never cut the story in half!
Return ONLY the corrected text with tags, no explanations.`;

    const userPrompt = language === 'uk'
        ? `Ось текст історії: \n\n${rawStoryWithHtml}\n\nВиправ граматику і узгодження, обов'язково зберігаючи всі HTML теги.`
        : `Here is the story text: \n\n${rawStoryWithHtml}\n\nFix grammar and agreement, making sure to preserve all HTML tags.`;

    const refined = await callGroq([
        { role: 'system', content: systemPrompt },
        { role: 'user', content: userPrompt }
    ], 1500, seed, 2, false);

    return refined || rawStoryWithHtml;
}

/**
 * Generate N dynamic questions for a specific topic.
 */
export async function generateCustomQuestions(
    topic: string,
    count: number,
    language: 'uk' | 'en' = 'uk'
): Promise<string[]> {
    const systemPrompt = language === 'uk'
        ? `Ти — креативний ведучий гри "Чепуха" (Mad Libs). Гравці по черзі відповідають на твої питання, щоб скласти спільну смішну історію.
Тема: "${topic}".
РОЗПІЗНАВАННЯ ТЕМИ: Гравці часто пишуть назви ігор, фільмів, аніме чи стримерів кирилицею або сленгом (напр. "Айзек" = The Binding of Isaac, "Фортнайт" = Fortnite, "Мьюдженикс" = Mewgenics, "Джесус" = JesusAVGN). Спочатку точно розпізнай тему за змістом і згадай її реальний лор (персонажі, предмети, локації, боси, меми).
ЯКЩО ТЕМА ВИГАДАНА, РІДКІСНА АБО ЦЕ ОДНЕ СЛОВО (наприклад "геп") — НЕ ПИТАЙ "Хто такий ${topic}?" чи "Що означає ${topic}?". Натомість увімкни уяву: обіграй співзвуччя, переклад іншою мовою (наприклад "геп" -> англ. "gap" як розрив реальності), пародію на Marvel/кіно/ігри чи секретний артефакт, і побудуй навколо цього яскравий сюжет!
ЗАВДАННЯ: Створи ${count} КОРОТКИХ відкритих питань (3-7 слів кожне!) українською мовою у форматі гри "Чепуха" (щоб гравці відповідали іменниками, діями або фразами, а не "так/ні").
КРИТИЧНІ ПРАВИЛА:
1. НІЯКИХ МЕТА-ПИТАНЬ І ВІКТОРИН: ЗАБОРОНЕНО питати "Хто це?", "Що це за гра/тема?", "Що таке ...?", "Що означає ...?". Питання ВИКЛЮЧНО всередині сюжету!
2. ЗАБОРОНЕНО ПИТАННЯ "ТАК/НІ": НІКОЛИ не починай питання зі слів "Чи зможе...", "Чи вдасться...", "Чи знайде...". Питай ЛИШЕ відкрито: "Хто...", "Що...", "Куди...", "Яку зброю...", "Що сказав...", "Чим закінчилось...".
3. КОРОТКО І СМІШНО: Максимум 3-7 слів у питанні! Приклад гарного ланцюжка для стрімера: ["Хто увірвався на стрім?", "Який треш-челендж задонатили?", "Що чат почав спамити?", "Що він пообіцяв за донат?", "Чим закінчився стрім?"].
4. ЯКЩО ТЕМА ЦЕ ГРА: Герой — персонаж гри. ЗАБОРОНЕНО згадувати "геймерів" або гравців за ПК.
5. ЧІТКИЙ ЛОР І АНТИ-ГАЛЮЦИНАЦІЇ: Для відомих ігор/персон використовуй ТІЛЬКИ 100% реальні факти, предмети, локації та босів. АБСОЛЮТНО ЗАБОРОНЕНО вигадувати неіснуючі назви (як «рівень Гріхи», «Гігантський Голем» в Айзеку чи «щит Палаючих Пташок» у Фортнайті)! Якщо не впевнений у точній власній назві — пиши прості реальні слова зі світу гри («підвал», «скриня», «сльози», «Буря», «лут», «бос»).
6. ГРАМАТИКА: Питай грамотно українською (узгоджуй роди: "Що сказала Мама?", а не "сказав Мама"; "Яка зброя?", а не "Який зброя") і не вигадуй дивних слів.
7. БЕЗ символу "|" у тексті питань. Власні іноземні назви залишай в оригіналі (англійською).
Формат відповіді: СУВОРО JSON об'єкт з ключами "universe" (короткий висновок про світ) та "questions" (масив з ${count} рядків).`
        : `You are a creative host for a Mad Libs game ("Chepuha"). Players answer questions in turn to build a funny story.
Topic: "${topic}".
IF WEB CONTEXT IS PROVIDED — use those real facts, characters, memes, streams, or lore starting from question 1.
IF THE TOPIC IS MADE-UP OR OBSCURE (e.g. a slang/invented word) — DO NOT ask "Who is ${topic}?" or "What does ${topic} mean?". Instead, invent a hilarious, vivid premise using wordplay, cross-language puns, or pop-culture parodies, and build a cohesive story around it!
TASK: Create ${count} SHORT questions (4-8 words each) in English forming a cohesive story chain.
CRITICAL RULES:
1. NO META-QUESTIONS: FORBIDDEN to ask "What game is this?", "Who is this?". Questions MUST be strictly IN-UNIVERSE.
2. IF IT'S A GAME: The hero is a character in the game. FORBIDDEN to mention "gamers" or "players at computers".
3. STRICT LORE: Use only real details of this topic/universe.
4. STORY CHAIN: Progress naturally from setup -> action -> twist -> climax -> ending.
5. NO "|" characters in questions.
Output format: STRICTLY a JSON object with keys "universe" and "questions" (array of ${count} strings).`;

    const storyAnglesUk = [
        'несподівана зустріч і хаос',
        'пошук рідкісного луту або артефакту',
        'втеча від небезпечного ворога чи пастки',
        'абсурдна бійка з босом',
        'дивакувата угода або зрада',
        'комічна повсякденна ситуація у цьому світі'
    ];
    const storyAnglesEn = [
        'an unexpected chaotic encounter',
        'hunting for rare loot or an artifact',
        'escaping a dangerous enemy or trap',
        'an absurd boss fight',
        'a weird deal or betrayal',
        'a comedic everyday situation in this universe'
    ];
    const randomAngle = language === 'uk'
        ? storyAnglesUk[Math.floor(Math.random() * storyAnglesUk.length)]
        : storyAnglesEn[Math.floor(Math.random() * storyAnglesEn.length)];

    const userPrompt = language === 'uk'
        ? `Тема: "${topic}". Фокус сюжету для цієї партії: ${randomAngle}. Згенеруй рівно ${count} унікальних сюжетних питань за правилами (кожна гра має бути з новими, свіжими питаннями!). Поверни лише валідний JSON з ключами "universe" та "questions".\n(Варіант: #${Math.floor(Math.random() * 10000)})`
        : `Topic: "${topic}". Story focus for this match: ${randomAngle}. Generate exactly ${count} unique story questions following the rules (make them fresh and different every match!). Return ONLY valid JSON with "universe" and "questions".\n(Seed: #${Math.floor(Math.random() * 10000)})`;

    try {
        const response = await callGroq([
            { role: 'system', content: systemPrompt },
            { role: 'user', content: userPrompt }
        ], 1400, undefined, 2, true, 0.85, topic);

        let cleanResponse = response.trim();
        cleanResponse = cleanResponse.replace(/^```(json)?\s*/i, '').replace(/\s*```$/i, '').trim();
        const parsed = JSON.parse(cleanResponse);
        
        let qArray: unknown[] = [];
        if (Array.isArray(parsed)) {
            qArray = parsed;
        } else if (parsed.questions && Array.isArray(parsed.questions)) {
            qArray = parsed.questions;
        } else {
            for (const key of Object.keys(parsed)) {
                if (Array.isArray(parsed[key])) {
                    qArray = parsed[key];
                    break;
                }
            }
        }

        const sanitized = qArray
            .map(item => String(item || '').replace(/\|/g, ' - ').trim())
            .filter(Boolean);

        if (sanitized.length >= count) {
            return sanitized.slice(0, count);
        }
        throw new Error(`Invalid questions array length: ${sanitized.length}/${count}`);
    } catch (e) {
        console.error("Failed to parse custom questions JSON from Groq", e);
        const fallbackQuestions = language === 'uk' ? [
            `Хто такий ${topic}?`,
            `Де був ${topic}?`,
            `З ким зустрівся ${topic}?`,
            `Що сказав ${topic}?`,
            `Що несподіваного зробив ${topic}?`,
            `Чим все закінчилось для ${topic}?`,
            `Який секрет приховує ${topic}?`,
            `Куди зник ${topic}?`,
            `Яка мрія у ${topic}?`,
            `Що знайшов ${topic}?`,
            `Чого боїться ${topic}?`,
            `Яка суперсила у ${topic}?`
        ] : [
            `Who is ${topic}?`,
            `Where was ${topic}?`,
            `Who did ${topic} meet?`,
            `What did ${topic} say?`,
            `What unexpected thing did ${topic} do?`,
            `How did it end for ${topic}?`,
            `What secret does ${topic} hide?`,
            `Where did ${topic} disappear to?`,
            `What is ${topic}'s dream?`,
            `What did ${topic} find?`,
            `What is ${topic} afraid of?`,
            `What superpower does ${topic} have?`
        ];
        return fallbackQuestions.slice(0, count);
    }
}

const ttsCache = new Map<string, string>();

// Local English-to-Cyrillic phonetic transliteration map
const TRANSLITERATION_MAP: Record<string, string> = {
    'th': 'з', 'sh': 'ш', 'ch': 'ч', 'ph': 'ф', 'wh': 'в',
    'ck': 'к', 'gh': 'г', 'ng': 'нг', 'tion': 'шн', 'sion': 'жн',
    'ight': 'айт', 'ough': 'оу', 'oo': 'у', 'ee': 'і',
    'ea': 'і', 'ou': 'ау', 'ow': 'оу', 'ai': 'ей', 'ay': 'ей',
    'oi': 'ой', 'oy': 'ой', 'au': 'о', 'aw': 'о',
    'a': 'а', 'b': 'б', 'c': 'к', 'd': 'д', 'e': 'е', 'f': 'ф',
    'g': 'г', 'h': 'х', 'i': 'і', 'j': 'дж', 'k': 'к', 'l': 'л',
    'm': 'м', 'n': 'н', 'o': 'о', 'p': 'п', 'q': 'к', 'r': 'р',
    's': 'с', 't': 'т', 'u': 'у', 'v': 'в', 'w': 'в', 'x': 'кс',
    'y': 'й', 'z': 'з'
};

function transliterateWord(word: string): string {
    let result = '';
    let i = 0;
    const lower = word.toLowerCase();
    while (i < lower.length) {
        let matched = false;
        // Try longest match first (4, 3, 2 chars)
        for (let len = 4; len >= 1; len--) {
            const substr = lower.substring(i, i + len);
            if (TRANSLITERATION_MAP[substr]) {
                result += TRANSLITERATION_MAP[substr];
                i += len;
                matched = true;
                break;
            }
        }
        if (!matched) {
            result += lower[i];
            i++;
        }
    }
    return result;
}

function transliterateEnglishWords(text: string): string {
    // Find sequences of Latin characters and transliterate them
    return text.replace(/[A-Za-z]+/g, (match) => transliterateWord(match));
}

/**
 * Prepare and clean text specifically for the TTS engine.
 * Converts numbers to words, removes parenthesis alternatives like (-ла), 
 * and ensures perfect grammar for text-to-speech reading.
 */
export function prepareTextForTTS(
    rawText: string,
    language: 'uk' | 'en' = 'uk'
): string {
    if (ttsCache.has(rawText)) {
        return ttsCache.get(rawText)!;
    }

    // Add longer pauses for punctuation
    let localText = rawText.replace(/\./g, ' ... ');
    localText = localText.replace(/,/g, ' - ');
    localText = localText.replace(/<[^>]*>?/gm, '');
    
    // Remove gender parenthesis e.g. "сказав(-ла)" -> "сказав"
    localText = localText.replace(/\(-[а-яА-Яa-zA-ZіІїЇєЄґҐ]+\)/g, '');
    
    // Add spaces between long sequences of numbers
    localText = localText.replace(/(\d)(?=\d)/g, '$1 ');

    // Replace Russian "ы" with "и" since Ukrainian TTS engines might choke on it
    localText = localText.replace(/ы/g, 'и').replace(/Ы/g, 'И');

    // Add slight pauses after single letters so they are pronounced distinctly
    localText = localText.replace(/(^|\s)([а-яА-Яa-zA-ZіІїЇєЄґҐ])(\s|$)/g, '$1$2, $3');
    localText = localText.replace(/(^|\s)([а-яА-Яa-zA-ZіІїЇєЄґҐ])(\s|$)/g, '$1$2, $3');

    // Transliterate English words to Cyrillic phonetics for Ukrainian TTS
    if (language === 'uk' && /[A-Za-z]/.test(localText)) {
        localText = transliterateEnglishWords(localText);
    }

    ttsCache.set(rawText, localText);
    return localText;
}

/**
 * Generate a dynamic question for the specific story sheet based on previous answers.
 */
export async function generateNextQuestion(
    topic: string,
    previousAnswers: string[],
    myPreviousAnswers: string[],
    roundInfo: { currentRound: number, gameLength: number, isSolo: boolean },
    language: 'uk' | 'en' = 'uk'
): Promise<string | null> {
    let questionType: 'normal' | 'sheet_followup' | 'player_followup' = 'normal';
    const { currentRound, gameLength, isSolo } = roundInfo;
    const targetRound = currentRound + 1;
    
    // Determine random follow-up rounds based on the length of the first answer (pseudo-random per sheet)
    const seed = previousAnswers.length > 0 ? previousAnswers[0].length : 0;
    
    let followUpRounds: number[] = [];
    if (gameLength === 6) {
        followUpRounds = [seed % 2 === 0 ? 2 : 5];
    } else if (gameLength === 9) {
        followUpRounds = [seed % 2 === 0 ? 2 : 3, seed % 2 === 0 ? 7 : 8];
    } else if (gameLength === 12) {
        followUpRounds = [seed % 3 === 0 ? 3 : 4, seed % 2 === 0 ? 7 : 8, seed % 2 === 0 ? 10 : 11];
    }

    if (isSolo) {
        if (followUpRounds.includes(targetRound)) questionType = 'player_followup';
    } else {
        if (followUpRounds.includes(targetRound)) questionType = 'sheet_followup';
    }

    if (previousAnswers.length === 0) {
        questionType = 'normal';
    }
    if (questionType === 'player_followup' && myPreviousAnswers.length === 0) {
        questionType = 'sheet_followup';
    }

    if (questionType === 'normal') {
        return null; // Return null so the system keeps the originally generated predefined question for this round
    }

    let systemPrompt = language === 'uk'
        ? `Ти — креативний ведучий гри "Чепуха" (Mad Libs). Тема: "${topic}".\nСПОЧАТКУ: Розшифруй тему і згадай її офіційний лор.\nЗАВДАННЯ: Згенеруй СУПЕР КОРОТКЕ (3-7 слів) і СМІШНЕ запитання.\nКРИТИЧНІ ПРАВИЛА:\n1. НІЯКИХ МЕТА-ПИТАНЬ: ЗАБОРОНЕНО питати "Що це означає?", "Як це називається в цьому світі?", "Яка думка?". Питання має бути ВИКЛЮЧНО внутрішньосюжетним (in-universe)! Запитуй так, ніби гравець всередині гри.\n2. ФОРМАТ ЧЕПУХИ: Питай про дії або об'єкти (В кого влучили? Куди пішли? Що знайшли?).\n3. КОНКРЕТИКА: Використовуй реальні деталі лору цієї теми, а не загальні слова.\n4. БЕЗ ПЛЕЙСХОЛДЕРІВ.\n5. ОРИГІНАЛЬНІ НАЗВИ: Всі імена, зброю, локації пиши ТІЛЬКИ АНГЛІЙСЬКОЮ.\nПоверни ТІЛЬКИ текст питання.`
        : `You are a creative host for a Mad Libs game. Topic: "${topic}".\nFIRST: Recall the official lore.\nTASK: Generate a SUPER SHORT (3-7 words) FUNNY question.\nCRITICAL RULES:\n1. NO META-QUESTIONS: FORBIDDEN to ask "What does this mean?", "What is it called?". Questions MUST be exclusively IN-UNIVERSE!\n2. STORY FORMAT: Ask about actions/places (Who? Where? What did they do?).\n3. LORE DETAILS: Use real details from this universe.\n4. NO PLACEHOLDERS.\n5. KEEP ENGLISH NOUNS.\nReturn ONLY the question text.`;

    let userPrompt = '';

    if (questionType === 'player_followup' || questionType === 'sheet_followup') {
        const anchorAns = questionType === 'player_followup' && myPreviousAnswers.length > 0
            ? myPreviousAnswers[myPreviousAnswers.length - 1]
            : previousAnswers[previousAnswers.length - 1];
        if (language === 'uk') {
            systemPrompt += `\nСПЕЦІАЛЬНЕ ПРАВИЛО: Попередня відповідь у цьому аркуші — "${anchorAns}". Твоє наступне питання має ЛОГІЧНО ПРОДОВЖУВАТИ цю відповідь у світі теми "${topic}" (наприклад: якщо написано "пуля", спитай "В кого влучила ця пуля?" або "З чого вилетіла пуля?"). АБСОЛЮТНО ЗАБОРОНЕНО використовувати мета-фрази ("твоя відповідь") або питати про значення слів! Тільки сюжет!`;
            userPrompt = `Попередня відповідь: "${anchorAns}".\nСюжет аркуша: ${previousAnswers.join(' -> ')}.\nЗгенеруй сюжетне уточнююче питання (макс 7 слів). Ніколи не питай про значення слів чи реальний світ!`;
        } else {
            systemPrompt += `\nSPECIAL RULE: The previous answer on this sheet is "${anchorAns}". Your next question must logically CONTINUE this answer within the lore of "${topic}". E.g. if the answer is "bullet", ask "Which enemy did the bullet hit?". ABSOLUTELY FORBIDDEN to use meta-phrases or ask for definitions! Only plot!`;
            userPrompt = `Previous answer: "${anchorAns}".\nSheet plot: ${previousAnswers.join(' -> ')}.\nGenerate an in-universe follow-up question (max 7 words).`;
        }
    }

    try {
        const question = await callGroq([
            { role: 'system', content: systemPrompt },
            { role: 'user', content: userPrompt }
        ], 600, undefined, 2, false, 0.9, topic);
        const clean = (question || '').replace(/\|/g, ' - ').trim();
        return clean || null;
    } catch (e) {
        console.error("Failed to generate follow-up question:", e);
        return null;
    }
}
