import { task } from '@evst/ngrx-store';
import { Events } from './events';

export const analyticsTasks = task((on) => ({
  track: on(Events, (pipe: unknown) => pipe, { dispatch: false }),
}));
