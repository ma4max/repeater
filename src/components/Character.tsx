import React, { useEffect } from "react";
import {
  StyleSheet,
  View,
  ActivityIndicator,
  Text,
  StyleProp,
  ViewStyle,
  useWindowDimensions,
} from "react-native";
import { RiveView, useRive, useRiveFile, Fit } from "@rive-app/react-native";
import { useAppStore } from "../store/appStore";
import { AppState } from "../types";
import {
  RIVE_STATE_MACHINE,
  RIVE_INPUT_HEARING,
  RIVE_INPUT_TALKING,
} from "../constants";

interface CharacterProps {
  appState: AppState;
  containerStyle?: StyleProp<ViewStyle>;
}

export function Character({ appState, containerStyle }: CharacterProps) {
  const { width } = useWindowDimensions();

  const { riveFile, isLoading, error } = useRiveFile(
    require("../../assets/character.riv"),
  );
  const { riveViewRef, setHybridRef } = useRive();
  const setCharacterReady = useAppStore((state) => state.setCharacterReady);

  useEffect(() => {
    if (!riveViewRef) return;
    riveViewRef.setBooleanInputValue(
      RIVE_INPUT_HEARING,
      appState === "listening",
    );
    riveViewRef.setBooleanInputValue(
      RIVE_INPUT_TALKING,
      appState === "playing",
    );
  }, [appState]);

  useEffect(() => {
    if (!isLoading && !error && riveFile) {
      setCharacterReady(true);
    }
  }, [isLoading, error, riveFile, setCharacterReady]);

  if (isLoading) {
    return (
      <View style={styles.container}>
        <ActivityIndicator size="large" />
      </View>
    );
  }

  if (error || !riveFile) {
    return (
      <View style={styles.container}>
        <Text>Error loading animation</Text>
      </View>
    );
  }

  return (
    <View style={containerStyle}>
      <RiveView
        hybridRef={setHybridRef}
        file={riveFile}
        stateMachineName={RIVE_STATE_MACHINE}
        fit={Fit.Contain}
        autoPlay
        style={{ width, height: width }}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
  },
});
