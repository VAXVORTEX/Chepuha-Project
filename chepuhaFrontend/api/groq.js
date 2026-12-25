const MODEL_CANDIDATES = [
    'openai/gpt-oss-120b',
    'qwen/qwen3.8-27b',
    'openai/gpt-oss-20b'
];

const webContextCache = new Map();
const canonicalCache = new Map();

/**
 * Resolve Cyrillic/slang game, movie, or streamer names to canonical English Wikipedia titles
 * using a fast 1-token model call (e.g. "Айзек" -> "The Binding of Isaac (video game)", "Мьюдженикс" -> "Mewgenics").
 */
async function canonicalizeTopic(topic, apiKey) {
    // Skip LLM canonicalization when topic is already clean Latin/English (saves ~300-500ms)
    if (!/[а-яА-ЯіІїЇєЄґҐ]/.test(topic)) {
        return topic;
    }
    const key = topic.trim().toLowerCase();
    if (canonicalCache.has(key)) {
        return canonicalCache.get(key);
    }
    try {
        const res = await fetch('https://api.groq.com/openai/v1/chat/completions', {
            method: 'POST',
            signal: AbortSignal.timeout(1500),
            headers: {
                'Content-Type': 'application/json',
                'Authorization': `Bearer ${apiKey}`
            },
            body: JSON.stringify({
                model: 'qwen/qwen3.8-27b',
                messages: [
                    {
                        role: 'system',
                        content: 'If the user input is a real video game, movie, TV show, anime, manga, book, song, music band/artist, streamer/youtuber, meme or internet phenomenon (even in Cyrillic/slang/typo, e.g. Айзек -> The Binding of Isaac (video game), Мьюдженикс -> Mewgenics, Фортнайт -> Fortnite, Джесус -> JesusAVGN, Ночные Снайперы -> Nochniye Snaypery (band), песня про медведя -> Bear song meme), output ONLY its exact English Wikipedia page title (add "(video game)"/"(band)"/"(song)" if ambiguous). Recognise ANY media: games, films, series, anime, music and songs, memes, streamers, books, real people/figures — use your knowledge of world culture and the internet. If it is a made-up/unknown word or generic word (like геп), output NONE.'
                    },
                    { role: 'user', content: topic }
                ],
                max_tokens: 30,
                temperature: 0
            })
        });
        if (!res.ok) return null;
        const data = await res.json();
        const canonical = data.choices?.[0]?.message?.content?.trim() || '';
        if (!canonical || canonical.toUpperCase() === 'NONE' || canonical.length > 80) {
            canonicalCache.set(key, null);
            return null;
        }
        const cleaned = canonical.replace(/^["']|["']$/g, '').trim();
        if (canonicalCache.size > 100) canonicalCache.clear();
        canonicalCache.set(key, cleaned);
        return cleaned;
    } catch {
        return null;
    }
}

/**
 * Search Wikipedia (en/ru/uk) and DuckDuckGo Instant Answer for real-world context on a topic.
 * Returns a short summary string or empty string if nothing relevant is found.
 */
async function searchWebContext(topic, apiKey) {
    const cleanTopic = String(topic || '').trim();
    if (!cleanTopic || cleanTopic.length < 2) return '';

    const cacheKey = cleanTopic.toLowerCase();
    if (webContextCache.has(cacheKey)) {
        return webContextCache.get(cacheKey);
    }

    const q = encodeURIComponent(cleanTopic);
    const canonicalPromise = apiKey ? canonicalizeTopic(cleanTopic, apiKey) : Promise.resolve(null);

    const directSources = [
        { name: 'ddg', url: `https://api.duckduckgo.com/?q=${q}&format=json&no_html=1&skip_disambig=1` },
        { name: 'wiki_ru', url: `https://ru.wikipedia.org/w/api.php?action=query&list=search&srsearch=${q}&srlimit=2&format=json` },
        { name: 'wiki_uk', url: `https://uk.wikipedia.org/w/api.php?action=query&list=search&srsearch=${q}&srlimit=2&format=json` }
    ];

    const snippets = [];
    const [canonical] = await Promise.all([
        canonicalPromise,
        Promise.allSettled(directSources.map(async (src) => {
            const res = await fetch(src.url, {
                signal: AbortSignal.timeout(900),
                headers: { 'User-Agent': 'ChepuhaGame/1.0' }
            });
            if (!res.ok) return;
            const data = await res.json();
            if (src.name === 'ddg') {
                if (data.AbstractText) {
                    snippets.push(`DuckDuckGo: ${data.AbstractText.slice(0, 350)}`);
                }
            } else if (data.query?.search?.length) {
                const topicLower = cleanTopic.toLowerCase();
                const filtered = data.query.search.filter((item) => {
                    const titleLower = String(item.title || '').toLowerCase();
                    if (topicLower.length <= 4) {
                        return titleLower === topicLower || titleLower.startsWith(`${topicLower} (`) || titleLower.includes(` ${topicLower}`);
                    }
                    return true;
                });
                if (filtered.length > 0) {
                    const joined = filtered
                        .map((item) => `${item.title}: ${String(item.snippet || '').replace(/<[^>]+>/g, '')}`)
                        .join(' | ');
                    snippets.push(`${src.name}: ${joined.slice(0, 350)}`);
                }
            }
        }))
    ]);

    if (canonical) {
        try {
            const cleanCanonical = canonical.replace(/\s*\(video game\)/i, '').trim();
            const slug = encodeURIComponent(canonical.replace(/ /g, '_'));
            const fandomSub = cleanCanonical.toLowerCase().replace(/[^a-z0-9]/g, '');
            const [summaryRes, extractRes, steamRes, fandomRes] = await Promise.allSettled([
                fetch(`https://en.wikipedia.org/api/rest_v1/page/summary/${slug}`, {
                    signal: AbortSignal.timeout(900),
                    headers: { 'User-Agent': 'ChepuhaGame/1.0' }
                }),
                fetch(`https://en.wikipedia.org/w/api.php?action=query&prop=extracts&explaintext=1&exchars=1400&redirects=1&titles=${slug}&format=json`, {
                    signal: AbortSignal.timeout(900),
                    headers: { 'User-Agent': 'ChepuhaGame/1.0' }
                }),
                fetch(`https://store.steampowered.com/api/storesearch/?term=${encodeURIComponent(cleanCanonical)}&l=russian&cc=UA`, {
                    signal: AbortSignal.timeout(900),
                    headers: { 'User-Agent': 'ChepuhaGame/1.0' }
                }),
                fandomSub.length >= 3
                    ? fetch(`https://${fandomSub}.fandom.com/api.php?action=query&list=search&srsearch=${encodeURIComponent(cleanCanonical)}&srlimit=4&format=json`, {
                        signal: AbortSignal.timeout(900),
                        headers: { 'User-Agent': 'ChepuhaGame/1.0' }
                    })
                    : Promise.reject(new Error('short_slug'))
            ]);

            if (extractRes.status === 'fulfilled' && extractRes.value.ok) {
                const ed = await extractRes.value.json();
                const page = Object.values(ed.query?.pages || {})[0];
                if (page?.extract) {
                    snippets.unshift(`Wikipedia EN (${canonical}): ${String(page.extract).slice(0, 700)}`);
                }
            } else if (summaryRes.status === 'fulfilled' && summaryRes.value.ok) {
                const sd = await summaryRes.value.json();
                if (sd.extract) {
                    snippets.unshift(`Wikipedia EN (${canonical}): ${sd.extract.slice(0, 500)}`);
                }
            }

            if (fandomRes.status === 'fulfilled' && fandomRes.value.ok) {
                const fd = await fandomRes.value.json();
                const fTitles = (fd.query?.search || []).map((item) => item.title).filter(Boolean);
                if (fTitles.length > 0) {
                    snippets.push(`Fandom Wiki (${fandomSub}.fandom.com): ${fTitles.join(', ')}`);
                }
            }

            if (steamRes.status === 'fulfilled' && steamRes.value.ok) {
                const st = await steamRes.value.json();
                const firstApp = st.items?.[0];
                if (firstApp?.id) {
                    const detRes = await fetch(`https://store.steampowered.com/api/appdetails?appids=${firstApp.id}&l=russian`, {
                        signal: AbortSignal.timeout(900),
                        headers: { 'User-Agent': 'ChepuhaGame/1.0' }
                    });
                    if (detRes.ok) {
                        const det = await detRes.json();
                        const desc = det[firstApp.id]?.data?.short_description;
                        if (desc) {
                            snippets.push(`Steam (${firstApp.name}): ${desc.slice(0, 350)}`);
                        }
                    }
                }
            }
        } catch {
            // Ignore timeout on canonical summary
        }
    }

    const result = snippets.join('\n').slice(0, 1400);
    if (webContextCache.size > 100) {
        webContextCache.clear();
    }
    webContextCache.set(cacheKey, result);
    return result;
}

export default async function handler(req, res) {
    if (req.method !== 'POST') {
        return res.status(405).json({ error: 'Method Not Allowed' });
    }

    const apiKey = process.env.GROQ_API_KEY || process.env.VITE_GROQ_API_KEY;
    if (!apiKey) {
        return res.status(500).json({ error: 'GROQ API KEY is not configured on the server.' });
    }

    const { messages, maxTokens, seed, requireJson, temperature, searchTopic } = req.body || {};

    try {
        let finalMessages = Array.isArray(messages) ? [...messages] : [];

        if (searchTopic) {
            const webContext = await searchWebContext(searchTopic, apiKey);
            const groundingMsg = webContext
                ? `ДОВІДКА З ІНТЕРНЕТУ ПРО ТЕМУ "${searchTopic}":\n${webContext}\nУВАГА: Використовуй ПЕРЕДУСІМ точні факти про тему — це може бути гра, фільм, серіал, аніме, книга, ПІСНЯ чи ВУРСЬКИЙ гурт/виконавець, стрімер, мем чи реальна людина. Бери реальні персонажі, події, тексти пісень, меми та лор. Ігноруй випадкових тезок і не вигадуй неіснуючих фактів!`
                : `У відкритих джерелах не знайдено точної статті про "${searchTopic}". Якщо це вигадане або сленгове слово — НЕ питай "хто це / що це?", а придумай яскравий, смішний ігровий світ через асоціації, співзвуччя та каламбури.`;

            finalMessages = [
                { role: 'system', content: groundingMsg },
                ...finalMessages
            ];
        }

        let lastStatus = 500;
        let lastError = 'Unknown Groq error';

        for (const model of MODEL_CANDIDATES) {
            const isReasoningModel = model.startsWith('openai/gpt-oss');
            const effectiveMaxTokens = isReasoningModel
                ? Math.max(maxTokens || 800, 1500)
                : (maxTokens || 800);

            const response = await fetch('https://api.groq.com/openai/v1/chat/completions', {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'Authorization': `Bearer ${apiKey}`
                },
                body: JSON.stringify({
                    model,
                    messages: finalMessages,
                    max_tokens: effectiveMaxTokens,
                    temperature: temperature ?? 0.85,
                    ...(isReasoningModel ? { reasoning_effort: requireJson ? 'medium' : 'low' } : {}),
                    ...(typeof seed === 'number' ? { seed } : {}),
                    ...(requireJson ? { response_format: { type: 'json_object' } } : {})
                })
            });

            if (!response.ok) {
                lastStatus = response.status;
                lastError = await response.text();
                if (response.status === 400 || response.status === 404 || response.status === 429 || response.status >= 500) {
                    continue;
                }
                return res.status(response.status).json({ error: lastError });
            }

            const data = await response.json();
            const content = (data.choices?.[0]?.message?.content || '')
                .replace(/[\u202F\u00A0]/g, ' ')
                .trim();
            if (!content) {
                lastStatus = 502;
                lastError = `Empty content returned from ${model}`;
                continue;
            }
            return res.status(200).json({ content, model });
        }

        return res.status(lastStatus).json({ error: lastError });
    } catch (e) {
        return res.status(500).json({ error: e.message });
    }
}
