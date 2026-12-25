import React, { createContext, useContext, useState } from 'react';
import { DICTIONARY, Language, TranslationKey } from '../config/i18n';
interface LanguageContextType {
    language: Language;
    setLanguage: (lang: Language) => void;
    t: (key: TranslationKey) => string;
}
const LanguageContext = createContext<LanguageContextType | undefined>(undefined);
export const LanguageProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
    // Read saved language SYNCHRONOUSLY on first render — reading it in useEffect
    // caused a one-frame flip (default 'uk' -> saved 'en' or vice versa), which
    // flashed English question keys before the Ukrainian ones settled.
    const [language, setLanguageState] = useState<Language>(() => {
        try {
            const saved = localStorage.getItem('chepuha_lang') as Language;
            return saved === 'en' ? 'en' : 'uk';
        } catch {
            return 'uk';
        }
    });
    const setLanguage = (lang: Language) => {
        setLanguageState(lang);
        localStorage.setItem('chepuha_lang', lang);
    };
    const t = (key: TranslationKey): string => {
        return DICTIONARY[language][key] || key;
    };
    return (
        <LanguageContext.Provider value={{ language, setLanguage, t }}>
            {children}
        </LanguageContext.Provider>
    );
};
export const useLanguage = () => {
    const context = useContext(LanguageContext);
    if (!context) {
        throw new Error('useLanguage must be used within a LanguageProvider');
    }
    return context;
};