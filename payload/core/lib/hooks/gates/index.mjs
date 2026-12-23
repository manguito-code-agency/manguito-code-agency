import { checklist } from "./checklist.mjs";
import { commitMessage } from "./commit-message.mjs";
import { comments } from "./comments.mjs";
import { diagrams } from "./diagrams.mjs";
import { guard } from "./guard.mjs";
import { helpers } from "./helpers.mjs";
import { memory } from "./memory.mjs";
import { notify } from "./notify.mjs";
import { ownerAsk } from "./owner-ask.mjs";
import { placement } from "./placement.mjs";
import { plan } from "./plan.mjs";
import { staleChat } from "./stale-chat.mjs";
import { tracker } from "./tracker.mjs";

export const gates = [
  guard,
  helpers,
  commitMessage,
  placement,
  plan,
  comments,
  diagrams,
  checklist,
  staleChat,
  ownerAsk,
  memory,
  tracker,
  notify,
];
