import { createClient } from '@supabase/supabase-js';

const supabaseUrl = import.meta.env.VITE_SUPABASE_URL;
const supabaseAnonKey = import.meta.env.VITE_SUPABASE_ANON_KEY;

if (!supabaseUrl || !supabaseAnonKey) {
    throw new Error('Missing VITE_SUPABASE_URL or VITE_SUPABASE_ANON_KEY environment variables');
}

const fetchWithRetry = async (url: string | URL | Request, options?: RequestInit, retries = 2): Promise<Response> => {
    try {
        const response = await fetch(url, options);

        if (!response.ok && response.status >= 500 && retries > 0) {
            const delay = Math.pow(2, 2 - retries) * 1000;
            await new Promise(resolve => setTimeout(resolve, delay));
            return fetchWithRetry(url, options, retries - 1);
        }
        return response;
    } catch (err) {

        if (retries > 0) {
            const delay = Math.pow(2, 2 - retries) * 1000;
            await new Promise(resolve => setTimeout(resolve, delay));
            return fetchWithRetry(url, options, retries - 1);
        }
        throw err;
    }
};

export const supabase = createClient(supabaseUrl, supabaseAnonKey, {
    global: {
        fetch: fetchWithRetry
    },
    realtime: {
        timeout: 30000,
        heartbeatIntervalMs: 15000
    }
});