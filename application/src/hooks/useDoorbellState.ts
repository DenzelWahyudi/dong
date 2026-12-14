import { useEffect, useState } from 'react';
import {
  doorbellController,
  type DoorbellRuntimeState,
} from '@/services/doorbellController';

export function useDoorbellState(): DoorbellRuntimeState {
  const [state, setState] = useState<DoorbellRuntimeState>(() =>
    doorbellController.getState(),
  );

  useEffect(() => {
    return doorbellController.subscribe(setState);
  }, []);

  return state;
}
