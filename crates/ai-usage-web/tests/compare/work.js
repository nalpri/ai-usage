/** The questions about the tasks. No store here has any: `tests/golden/work-threads.js` asks for those. */
import { asking, refused, separately } from './questions.js';

const list = asking('workThreads.list');
const detail = asking('workThreads.detail');

const OPEN = { cursor: null, limit: 50, project: null, search: null, tab: 'open' };
const UNKNOWN = { threadId: '70000000-0000-4000-8000-000000009999' };

export const workConversations = ({ store }) =>
  separately([
    list('the open tasks', OPEN),
    list('the ended tasks', { ...OPEN, tab: 'done' }),
    detail('a task that is not there', UNKNOWN),
    ...(store.number === 0
      ? [...refused(list, { ...OPEN, project: 'example/shop', search: 'text' }), ...refused(detail, UNKNOWN)]
      : []),
  ]);
