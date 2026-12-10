import React, { createContext, useContext, useState, useEffect } from 'react';

export type ThemeType = 'dark' | 'light';

interface ThemeContextType {
  isLight: boolean;
  theme: ThemeType;
  setTheme: (theme: ThemeType) => void;
  toggleTheme: () => void;
}

const ThemeContext = createContext<ThemeContextType | undefined>(undefined);

export function ThemeProvider({ children }: { children: React.ReactNode }) {
  // The app now ships a single light Liquid Glass look. Theme is fixed to
  // 'light' so every surface gets the frosted-glass styling.
  const theme: ThemeType = 'light';

  useEffect(() => {
    const root = document.documentElement;
    const body = document.body;
    root.classList.add('light-theme');
    body.classList.add('light-theme');
  }, []);

  // Kept as no-ops so existing consumers keep working after the dark theme
  // and its toggle were removed.
  const setTheme = (_t: ThemeType) => {};
  const toggleTheme = () => {};

  const isLight = true;

  return (
    <ThemeContext.Provider value={{ isLight, theme, setTheme, toggleTheme }}>
      {children}
    </ThemeContext.Provider>
  );
}

export function useTheme() {
  const context = useContext(ThemeContext);
  if (!context) {
    throw new Error('useTheme must be used within a ThemeProvider');
  }
  return context;
}
