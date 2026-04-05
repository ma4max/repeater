import React, { useEffect } from "react";
import * as SplashScreen from "expo-splash-screen";
import { ErrorBoundary } from "./src/components/ErrorBoundary";
import { RepeaterScreen } from "./src/screens/RepeaterScreen";
import { useAppStore } from "./src/store/appStore";

SplashScreen.preventAutoHideAsync();

export default function App() {
  const isCharacterReady = useAppStore((state) => state.isCharacterReady);

  useEffect(() => {
    if (isCharacterReady) {
      setTimeout(() => {
        SplashScreen.hideAsync();
      }, 500);
    }
  }, [isCharacterReady]);

  return (
    <ErrorBoundary>
      <RepeaterScreen />
    </ErrorBoundary>
  );
}
