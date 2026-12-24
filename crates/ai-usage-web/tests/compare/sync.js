/** The questions about `sync.fleet`. Nothing but the store decides what it answers. */
import { asking, refused, separately } from './questions.js';

const fleet = asking('sync.fleet');

export const syncConversations = ({ store }) =>
  separately([fleet('all', {}), ...(store.number === 0 ? refused(fleet, {}) : [])]);
