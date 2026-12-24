import { MMKV, useMMKVBoolean } from "react-native-mmkv";

const storage = new MMKV({ id: "ui" });

/**
 * Collapsed/expanded state of a list section, kept across app restarts.
 * Returns the current state and a toggle.
 */
export function useCollapsed(key: string, defaultCollapsed: boolean): [boolean, () => void] {
  const [stored, setStored] = useMMKVBoolean(`collapsed.${key}`, storage);
  const collapsed = stored ?? defaultCollapsed;
  return [collapsed, () => setStored(!collapsed)];
}
