import { Platform } from "react-native";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { GuardianSharingSettings } from "@escronet/shared";
import { api } from "../api/api";

// Whether guardians see the transcript excerpt of this user's alerts (docs/guardian.md →
// Excerpt sharing). A consent of its own, separate from cloud transcription; off by
// default. The backend filters excerpts when guardians read alerts, so this is the only
// state; nothing is mirrored to native code.

export const GUARDIAN_SHARING_QUERY_KEY = ["guardianSharing"] as const;

/** Only protected users (Android) have alerts to share. */
export const GUARDIAN_SHARING_SUPPORTED = Platform.OS === "android";

export function useGuardianSharing() {
  return useQuery({
    queryKey: GUARDIAN_SHARING_QUERY_KEY,
    queryFn: () => api.guardians.getSharing(),
    enabled: GUARDIAN_SHARING_SUPPORTED,
  });
}

export function useUpdateGuardianSharing() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (shareExcerpts: boolean) => api.guardians.updateSharing({ shareExcerpts }),
    onSuccess: (settings: GuardianSharingSettings) => {
      queryClient.setQueryData(GUARDIAN_SHARING_QUERY_KEY, settings);
    },
  });
}
