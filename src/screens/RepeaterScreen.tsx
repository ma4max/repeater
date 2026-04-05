import React, { useEffect } from "react";
import {
  Alert,
  Image,
  Linking,
  StyleSheet,
  TouchableOpacity,
  useWindowDimensions,
  View,
} from "react-native";
import { MaterialIcons } from "@expo/vector-icons";
import { Character } from "../components/Character";
import { useVoiceRepeater } from "../hooks/useVoiceRepeater";
import { useAppStore } from "../store/appStore";
import { colors } from "../theme";
import type { AppState } from "../types";

const openSettings = (): Promise<void> => Linking.openSettings();

const showPermissionAlert = (): void => {
  Alert.alert(
    "Microphone Access Required",
    "This app needs microphone access to record and repeat your voice. Please enable it in Settings.",
    [
      { text: "Cancel", style: "cancel" },
      { text: "Open Settings", onPress: openSettings },
    ],
  );
};

export function RepeaterScreen() {
  const { width } = useWindowDimensions();
  const isCharacterReady = useAppStore((state) => state.isCharacterReady);
  const { appState, hasPermission } = useVoiceRepeater(isCharacterReady);

  useEffect(() => {
    if (hasPermission === false) showPermissionAlert();
  }, [hasPermission]);

  const characterState: AppState =
    isCharacterReady && hasPermission ? appState : "idle";

  return (
    <View style={styles.screen}>
      <Character containerStyle={styles.character} appState={characterState} />

      {hasPermission === false && (
        <TouchableOpacity
          style={styles.micIconContainer}
          onPress={openSettings}
        >
          <MaterialIcons name="mic-off" size={64} color={colors.error} />
        </TouchableOpacity>
      )}

      <Image
        source={require("../../assets/platform.png")}
        style={[
          styles.platform,
          { width: width + 500, height: width, left: -250 },
        ]}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  screen: {
    flex: 1,
    backgroundColor: colors.background,
    alignItems: "center",
    justifyContent: "center",
  },
  character: {
    zIndex: 1,
  },
  micIconContainer: {
    position: "absolute",
    top: "15%",
    alignSelf: "center",
    zIndex: 2,
    padding: 16,
    backgroundColor: colors.iconBackground,
    borderRadius: 50,
    shadowColor: colors.black,
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.25,
    shadowRadius: 4,
    elevation: 5,
  },
  platform: {
    position: "absolute",
    bottom: -45,
  },
});
