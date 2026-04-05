import { create } from "zustand";

interface AppStore {
  isCharacterReady: boolean;
  setCharacterReady: (ready: boolean) => void;
}

export const useAppStore = create<AppStore>((set) => ({
  isCharacterReady: false,
  setCharacterReady: (ready) => set({ isCharacterReady: ready }),
}));
