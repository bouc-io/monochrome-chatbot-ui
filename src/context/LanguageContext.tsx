import React, { useState } from "react";
import {
  LanguageContext,
  translations,
  type Language,
} from "@/context/useLanguage";
import logger from "@/lib/logger";

const log = logger.child("Language");

export const LanguageProvider = ({
  children,
}: {
  children: React.ReactNode;
}) => {
  const [language, setLanguage] = useState<Language>(() => {
    try {
      const saved = localStorage.getItem("language") as Language;
      return saved && ["english", "french", "spanish"].includes(saved)
        ? saved
        : "english";
    } catch {
      return "english";
    }
  });

  const handleSetLanguage = (newLanguage: Language) => {
    log.info("Setting language to:", newLanguage);
    setLanguage(newLanguage);
    try {
      localStorage.setItem("language", newLanguage);
    } catch (error) {
      log.error("Failed to save language to localStorage:", error);
    }
  };

  const contextValue = {
    language,
    setLanguage: handleSetLanguage,
    t: translations[language],
  };

  log.info("LanguageProvider rendering with:", contextValue);

  return (
    <LanguageContext.Provider value={contextValue}>
      {children}
    </LanguageContext.Provider>
  );
};
