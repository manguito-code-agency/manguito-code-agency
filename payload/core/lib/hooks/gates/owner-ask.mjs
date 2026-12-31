import { noteQuestion, recordAnswer, recordAsk } from "../../state/asked.mjs";
import { isSystemText } from "../transcript.mjs";

const OWN_ANSWERS =
  "owner-ask: only the owner answers a question to them. Ask again with the questions alone, without `answers`.";

function carriesAnswers(answers) {
  if (answers === undefined || answers === null) return false;
  return typeof answers !== "object" || Object.keys(answers).length > 0;
}

const source = (event, ctx) => ({
  env: ctx.env,
  sessionId: event.sessionId,
  workspace: ctx.workspace,
});

const words = (ctx) => ({
  extraPhrases: ctx.kit?.rules?.git?.askPhrases ?? null,
});

const TYPED_BY_OWNER = new Set(["", "user", "typed"]);

function onPrompt(event, ctx) {
  if (!event.turnStart || event.subagent) return null;
  if (!TYPED_BY_OWNER.has(event.promptSource)) return null;
  if (event.prompt === "" || isSystemText(event.prompt)) return null;
  recordAsk({
    ...source(event, ctx),
    ...words(ctx),
    message: event.prompt,
    promptId: event.promptId,
    transcriptPath: event.transcriptPath,
  });
  return null;
}

function beforeQuestion(event, ctx) {
  const { id, input } = event.ask;
  if (carriesAnswers(input.answers)) {
    return { action: "block", message: OWN_ANSWERS };
  }
  noteQuestion({
    ...source(event, ctx),
    toolUseId: id,
    questions: input.questions,
  });
  return null;
}

function afterQuestion(event, ctx) {
  const { id, response } = event.ask;
  recordAnswer({
    ...source(event, ctx),
    ...words(ctx),
    toolUseId: id,
    response,
  });
  return null;
}

const ON_QUESTION = {
  "pre-tool": beforeQuestion,
  "post-tool": afterQuestion,
};

export const ownerAsk = {
  key: "ownerAsk",
  events: ["prompt", "pre-tool", "post-tool"],
  run(event, ctx) {
    if (event.fromSubagent) return null;
    if (event.event === "prompt") return onPrompt(event, ctx);
    return event.ask ? ON_QUESTION[event.event](event, ctx) : null;
  },
};
