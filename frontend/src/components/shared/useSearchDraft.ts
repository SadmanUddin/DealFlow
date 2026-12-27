import { useState } from "react";

export function useSearchDraft(value: string) {
  const [state, setState] = useState({ value, draft: value });
  if (state.value !== value) setState({ value, draft: value });
  return [
    state.value === value ? state.draft : value,
    (draft: string) => setState({ value, draft }),
  ] as const;
}
