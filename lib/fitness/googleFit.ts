// Google Fit web sync was removed (deprecated API, security: unauthenticated
// server routes). Steps now come from the native Health integration or manual
// entry. These stubs keep the steps page compiling and report "not connected".
export function connectGoogleFit(_uid: string) {
  /* removed */
}

export async function fetchStepsFromServer(
  _uid: string
): Promise<{ connected: boolean; steps: number | null }> {
  return { connected: false, steps: null };
}
