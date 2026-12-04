/**
 * The travel agent on LangGraph: an explicit graph, gated into intake and
 * planning by the guest's confirmed brief (read from the API on every run, so
 * the hand-off is decided in code, not by the model). Widgets are tool calls
 * that pause the graph with `interrupt()` until the guest answers.
 *
 *   START → loadIntake ─┬→ intakeAgent → prepareWidget → awaitGuest → loadIntake
 *                       │   ⇅ └→ END      └→ intakeAgent (invalid widget)
 *                       │  [intakeSearch]
 *                       └→ [retrieve] → planner ⇄ search
 *                                         └→ END
 *
 * `retrieve` runs only with `LANGGRAPH_KB_MODE=node`. With `tool`, `kb_search`
 * joins `web_search` in the search node, and intake gets it too (through
 * `intakeSearch`) so a guest's questions about our policies are answered
 * before the brief is confirmed.
 */
import type { BaseChatModel } from '@langchain/core/language_models/chat_models';
import {
  AIMessage,
  HumanMessage,
  SystemMessage,
  ToolMessage,
  type BaseMessage,
} from '@langchain/core/messages';
import type { RunnableConfig } from '@langchain/core/runnables';
import {
  Annotation,
  END,
  type LangGraphRunnableConfig,
  MessagesAnnotation,
  START,
  StateGraph,
  interrupt,
  type BaseCheckpointSaver,
} from '@langchain/langgraph';
import { ToolNode } from '@langchain/langgraph/prebuilt';
import {
  BRIEF_CONFIRMED_MESSAGE,
  IntakeComponent,
  KB_SEARCH_EVENT_TYPE,
  WIDGET_NOT_SHOWN_PREFIX,
  WidgetAnswerSchema,
  interestsAnswer,
  type IntakeComponentData,
  type IntakeContext,
  type KbPassage,
  type WidgetAnswer,
} from '@travel-agent/shared';
import type { IntakeClient, KbClient, SearchClient } from './apiClient.js';
import {
  SEARCH_LIMIT_NOTE,
  flattenToolCalls,
  repairHistory,
  toolCallsAsText,
} from './history.js';
import {
  INTAKE_FALLBACK_LINE,
  MAX_SEARCHES_PER_REPLY,
  WIDGET_LINES,
  intakePrompt,
  plannerPrompt,
  type KbPrompt,
} from './prompts.js';
import {
  BLOCKED_GUEST_MESSAGE,
  WITHHELD,
  type RetrievedTextGuard,
} from './guardrail.js';
import {
  formatPassages,
  KB_MAX_RESULTS,
  kbSearchTool,
} from './tools/kbSearch.js';
import { webSearchTool } from './tools/webSearch.js';
import {
  PRESENT_BRIEF,
  WIDGET_TOOLS,
  presentBrief,
  suggestInterests,
  widgetFor,
} from './tools/widgets.js';

export const NOT_SHOWN =
  'Not shown: a detail is missing. Ask the guest for it instead of guessing.';
const ONE_AT_A_TIME = 'Not shown: only one widget can be shown at a time.';
const NOT_WITH_WIDGET =
  'Not run: a lookup cannot share a message with a widget. Search first, then show it.';
/** After this many "Not shown" results in a row, the intake stops trying. */
export const MAX_INVALID_WIDGETS = 2;

/** Model-bearing steps per run; a confirm → plan turn with three searches is about 10. */
export const RECURSION_LIMIT = 16;

// Anthropic's automatic prompt caching: one breakpoint on the last block,
// moved forward as the conversation grows, so each call reads the system
// prompt and history the previous call wrote. Without it every call pays full
// input (Inkeep caches by default, so this keeps the cost comparison fair).
export const CACHE = { cache_control: { type: 'ephemeral' } } as const;

export const GraphState = Annotation.Root({
  ...MessagesAnnotation.spec,
  /** The guest's intake record, read from the API at the start of every run. */
  intake: Annotation<IntakeContext | null>({
    reducer: (_, next) => next,
    default: () => null,
  }),
  /** Widgets shown, by the tool call that produced them. */
  widgets: Annotation<Record<string, IntakeComponentData>>({
    reducer: (current, update) => ({ ...current, ...update }),
    default: () => ({}),
  }),
  /** Help articles retrieved for this run (`node` mode only); `null` when the lookup failed or the guard withheld it. */
  kbPassages: Annotation<KbPassage[] | null>({
    reducer: (_, next) => next,
    default: () => null,
  }),
});
export type State = typeof GraphState.State;

/** What the interrupt carries to the browser. */
export interface WidgetInterrupt {
  toolCallId: string;
  widget: IntakeComponentData;
}

export type KbMode = 'off' | 'tool' | 'node';

export interface GraphDeps {
  models: {
    intake: BaseChatModel;
    planner: BaseChatModel;
  };
  intakeClient: IntakeClient;
  searchClient: SearchClient;
  /** RAG for the planner; off when absent. */
  kb?: { client: KbClient; mode: KbMode };
  /** Checks retrieved web and KB text before the planner reads it; off when absent. */
  guard?: RetrievedTextGuard;
  checkpointer: BaseCheckpointSaver;
}

/** The conversation id the API passes alongside the (per-claim) thread id. */
export function conversationIdOf(config: RunnableConfig): string {
  const id = config.configurable?.conversation_id;
  if (typeof id !== 'string' || !id) throw new Error('No conversation id');
  return id;
}

/** A message's text, whether its content is a string or content blocks. */
export const textOf = (content: BaseMessage['content']): string =>
  typeof content === 'string'
    ? content
    : content
        .map((b) => ('text' in b && typeof b.text === 'string' ? b.text : ''))
        .join('');

const lastAi = (messages: readonly BaseMessage[]) =>
  [...messages].reverse().find((m) => AIMessage.isInstance(m));

/** Messages since the guest last spoke (a human message, or a widget answer). */
function sinceGuest(messages: readonly BaseMessage[]): BaseMessage[] {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    const widgetAnswer =
      ToolMessage.isInstance(m) &&
      WIDGET_TOOLS.has(m.name ?? '') &&
      !textOf(m.content).startsWith(WIDGET_NOT_SHOWN_PREFIX);
    if (m.getType() === 'human' || widgetAnswer) return messages.slice(i + 1);
  }
  return [...messages];
}

/** What to look up for the guest's latest message: the brief itself on the confirm turn. */
export function kbQuery(
  messages: readonly BaseMessage[],
  intake: IntakeContext,
): string {
  const said = textOf(
    [...messages].reverse().find((m) => m.getType() === 'human')?.content ?? '',
  );
  if (said && said !== BRIEF_CONFIRMED_MESSAGE) return said;
  const about = [intake.purpose, intake.interests].filter(Boolean).join(', ');
  return [intake.destination, about].filter(Boolean).join(': ');
}

/** The widget call of the last AI message that hasn't been answered yet. */
function pendingWidgetCall(messages: readonly BaseMessage[]) {
  const ai = lastAi(messages);
  const answered = new Set(
    messages
      .filter((m) => ToolMessage.isInstance(m))
      .map((m) => m.tool_call_id),
  );
  return ai?.tool_calls?.find(
    (c) => c.id && WIDGET_TOOLS.has(c.name) && !answered.has(c.id),
  );
}

/** What the guest's answer tells the intake model, as the tool's result. */
export function parseAnswer(raw: unknown): WidgetAnswer {
  const parsed = WidgetAnswerSchema.safeParse(raw);
  return parsed.success ? parsed.data : { type: 'reply', text: '(no answer)' };
}

/** The guest's answer in their own words, as the app would have sent it. */
export function guestWords(answer: WidgetAnswer): string {
  if (answer.type === 'interests') return interestsAnswer(answer.labels);
  if (answer.type === 'confirm') return BRIEF_CONFIRMED_MESSAGE;
  return answer.text;
}

export function answerText(
  widget: IntakeComponentData | undefined,
  answer: WidgetAnswer,
): string {
  const fits =
    (answer.type === 'interests' &&
      widget?.name === IntakeComponent.InterestPicker) ||
    (answer.type === 'confirm' && widget?.name === IntakeComponent.TripBrief);
  if (answer.type === 'interests' && fits)
    return answer.labels.length
      ? `The guest picked: ${answer.labels.join(', ')}.`
      : 'The guest picked no interests.';
  if (answer.type === 'confirm' && fits)
    return 'The guest confirmed the brief.';
  return `The guest answered in their own words: ${guestWords(answer)}`;
}

/**
 * Replaces the text of a reply that shows a widget with its fixed line. The
 * guest sees this text, and the model sometimes explains its intake step
 * there ("Purpose is specific, so I skip the interests step") despite the
 * prompt; reasoning blocks and tool calls are kept as they are.
 */
export function withWidgetLine(
  response: BaseMessage,
  history: readonly BaseMessage[],
): BaseMessage {
  if (!AIMessage.isInstance(response)) return response;
  const widget = response.tool_calls?.find((c) => WIDGET_TOOLS.has(c.name));
  if (!widget) return response;
  const line =
    widget.name !== PRESENT_BRIEF
      ? WIDGET_LINES.interests
      : briefShown(history)
        ? WIDGET_LINES.updatedBrief
        : WIDGET_LINES.brief;
  let content: AIMessage['content'] = line;
  if (typeof response.content !== 'string') {
    const kept = response.content.filter((b) => b.type !== 'text');
    const at = kept.findIndex((b) => !/reasoning|thinking/.test(b.type));
    const i = at === -1 ? kept.length : at;
    content = [
      ...kept.slice(0, i),
      { type: 'text', text: line },
      ...kept.slice(i),
    ];
  }
  return new AIMessage({
    id: response.id,
    content,
    name: response.name,
    additional_kwargs: response.additional_kwargs,
    response_metadata: response.response_metadata,
    tool_calls: response.tool_calls,
    invalid_tool_calls: response.invalid_tool_calls,
    usage_metadata: response.usage_metadata,
  });
}

/** Whether a brief was actually shown earlier (not refused as invalid). */
function briefShown(history: readonly BaseMessage[]): boolean {
  const ids = new Set(
    history.flatMap((m) =>
      AIMessage.isInstance(m)
        ? (m.tool_calls ?? [])
            .filter((c) => c.name === PRESENT_BRIEF && c.id)
            .map((c) => c.id!)
        : [],
    ),
  );
  return history.some(
    (m) =>
      ToolMessage.isInstance(m) &&
      ids.has(m.tool_call_id) &&
      !textOf(m.content).startsWith(WIDGET_NOT_SHOWN_PREFIX),
  );
}

/**
 * The reply to add to state. When the model guardrail blocked the call, the
 * guest's last message is also swapped for a placeholder: Converse checks the
 * whole history on every call, so keeping it would block every later turn.
 */
function withBlockedRemoved(
  messages: readonly BaseMessage[],
  response: BaseMessage,
): BaseMessage[] {
  const meta = response.response_metadata as { finish_reason?: string };
  if (meta?.finish_reason !== 'guardrail_intervened') return [response];
  const guest = messages.findLast((m) => HumanMessage.isInstance(m));
  return guest?.id
    ? [
        new HumanMessage({ id: guest.id, content: BLOCKED_GUEST_MESSAGE }),
        response,
      ]
    : [response];
}

export function buildGraph({
  models,
  intakeClient,
  searchClient,
  kb,
  guard,
  checkpointer,
}: GraphDeps) {
  const webSearch = webSearchTool(searchClient, guard);
  const kbMode = kb?.mode ?? 'off';
  const lookups =
    kb && kbMode === 'tool'
      ? [webSearch, kbSearchTool(kb.client, guard)]
      : [webSearch];
  const lookupNames = new Set<string>(lookups.map((t) => t.name));
  const intakeLookups = lookups.filter((t) => t.name !== webSearch.name);
  const intakeLookupNames = new Set<string>(intakeLookups.map((t) => t.name));
  const widgetTools = [suggestInterests, presentBrief];
  const intakeModel = models.intake.bindTools!(
    [...widgetTools, ...intakeLookups],
    CACHE as never,
  );
  const intakeModelCapped = intakeLookups.length
    ? models.intake.bindTools!(widgetTools, CACHE as never)
    : intakeModel;

  async function loadIntake(_: State, config: RunnableConfig) {
    return { intake: await intakeClient.context(conversationIdOf(config)) };
  }

  async function intakeAgent(state: State) {
    // Consecutive by construction: any widget answer resets sinceGuest().
    const recent = sinceGuest(state.messages).filter(
      (m) => ToolMessage.isInstance(m) && textOf(m.content) === NOT_SHOWN,
    ).length;
    if (recent >= MAX_INVALID_WIDGETS)
      return { messages: [new AIMessage(INTAKE_FALLBACK_LINE)] };
    const lookupsSoFar = sinceGuest(state.messages).filter(
      (m) => ToolMessage.isInstance(m) && intakeLookupNames.has(m.name ?? ''),
    ).length;
    const model =
      lookupsSoFar >= MAX_SEARCHES_PER_REPLY ? intakeModelCapped : intakeModel;
    const response = await model.invoke([
      new SystemMessage(
        intakePrompt(state.intake!, { kbSearch: intakeLookups.length > 0 }),
      ),
      ...repairHistory(state.messages),
    ]);
    return {
      messages: withBlockedRemoved(
        state.messages,
        withWidgetLine(response, state.messages),
      ),
    };
  }

  async function prepareWidget(state: State, config: RunnableConfig) {
    const ai = lastAi(state.messages)!;
    const calls = (ai.tool_calls ?? []).filter((c) => c.id);
    const call = calls.find((c) => WIDGET_TOOLS.has(c.name)) ?? calls[0];
    const others = calls
      .filter((c) => c !== call)
      .map((c) =>
        WIDGET_TOOLS.has(c.name)
          ? new ToolMessage({
              tool_call_id: c.id!,
              name: c.name,
              content: ONE_AT_A_TIME,
            })
          : new ToolMessage({
              tool_call_id: c.id!,
              name: c.name,
              content: NOT_WITH_WIDGET,
              status: 'error',
            }),
      );
    const widget = call && widgetFor(call.name, call.args);
    if (!call || !widget) {
      return {
        messages: [
          ...(call
            ? [
                new ToolMessage({
                  tool_call_id: call.id!,
                  name: call.name,
                  content: NOT_SHOWN,
                }),
              ]
            : []),
          ...others,
        ],
      };
    }
    if (
      call.name === PRESENT_BRIEF &&
      widget.name === IntakeComponent.TripBrief
    )
      await intakeClient.saveDraft(conversationIdOf(config), widget.props);
    // Checkpointed before awaitGuest interrupts: a node that interrupts re-runs
    // from the top on resume, and loses updates made before the interrupt.
    return { widgets: { [call.id!]: widget }, messages: others };
  }

  function awaitGuest(state: State) {
    const call = pendingWidgetCall(state.messages);
    if (!call) return {};
    const widget = state.widgets[call.id!];
    const answer = parseAnswer(
      interrupt<WidgetInterrupt, unknown>({ toolCallId: call.id!, widget }),
    );
    return {
      messages: [
        new ToolMessage({
          tool_call_id: call.id!,
          name: call.name,
          content: answerText(widget, answer),
        }),
        // The guest's words as a guest turn too: the planner sees widget calls
        // flattened to text without their results (see flattenToolCalls), so
        // this is how it hears "That all looks perfect." and replies at once.
        new HumanMessage(guestWords(answer)),
      ],
    };
  }

  async function retrieve(state: State, config: LangGraphRunnableConfig) {
    try {
      const { passages } = await kb!.client.retrieve({
        query: kbQuery(state.messages, state.intake!),
        maxResults: KB_MAX_RESULTS,
      });
      const withheld =
        !!guard &&
        passages.length > 0 &&
        (await guard.check(formatPassages(passages), 'kb_retrieve')) ===
          WITHHELD;
      config.writer?.({
        type: KB_SEARCH_EVENT_TYPE,
        mode: 'node',
        state: 'done',
        documentIds: withheld ? [] : passages.map((p) => p.documentId),
      });
      return { kbPassages: withheld ? null : passages };
    } catch (err) {
      console.warn(
        `kb retrieve failed: ${err instanceof Error ? err.name : 'error'}`,
      );
      config.writer?.({
        type: KB_SEARCH_EVENT_TYPE,
        mode: 'node',
        state: 'error',
      });
      return { kbPassages: null };
    }
  }

  const kbPrompt = (state: State): KbPrompt | undefined =>
    kbMode === 'tool'
      ? { mode: 'tool' }
      : kbMode === 'node'
        ? { mode: 'node', passages: state.kbPassages }
        : undefined;

  async function planner(state: State) {
    const lookupsSoFar = sinceGuest(state.messages).filter(
      (m) => ToolMessage.isInstance(m) && lookupNames.has(m.name ?? ''),
    ).length;
    const capped = lookupsSoFar >= MAX_SEARCHES_PER_REPLY;
    const model = models.planner.bindTools!(
      capped ? [] : lookups,
      CACHE as never,
    );
    const history = flattenToolCalls(
      repairHistory(state.messages),
      WIDGET_TOOLS,
    );
    const response = await model.invoke([
      new SystemMessage(plannerPrompt(state.intake!, kbPrompt(state))),
      ...(capped ? toolCallsAsText(history, SEARCH_LIMIT_NOTE) : history),
    ]);
    return { messages: withBlockedRemoved(state.messages, response) };
  }

  const wantsTool = (state: State, names: Set<string>) =>
    Boolean(
      lastAi(state.messages)?.tool_calls?.some((c) => names.has(c.name)),
    ) && AIMessage.isInstance(state.messages.at(-1));

  const toPlanning = kbMode === 'node' ? 'retrieve' : 'planner';

  return new StateGraph(GraphState)
    .addNode('loadIntake', loadIntake)
    .addNode('intakeAgent', intakeAgent)
    .addNode('prepareWidget', prepareWidget)
    .addNode('awaitGuest', awaitGuest)
    .addNode('retrieve', retrieve)
    .addNode('planner', planner)
    .addNode('search', new ToolNode(lookups))
    .addNode('intakeSearch', new ToolNode(intakeLookups))
    .addEdge(START, 'loadIntake')
    .addConditionalEdges(
      'loadIntake',
      (s) => (s.intake?.briefConfirmed === 'yes' ? toPlanning : 'intakeAgent'),
      ['retrieve', 'planner', 'intakeAgent'],
    )
    .addEdge('retrieve', 'planner')
    .addConditionalEdges(
      'intakeAgent',
      (s) =>
        wantsTool(s, WIDGET_TOOLS)
          ? 'prepareWidget'
          : wantsTool(s, intakeLookupNames)
            ? 'intakeSearch'
            : END,
      ['prepareWidget', 'intakeSearch', END],
    )
    .addEdge('intakeSearch', 'intakeAgent')
    .addConditionalEdges(
      'prepareWidget',
      (s) => (pendingWidgetCall(s.messages) ? 'awaitGuest' : 'intakeAgent'),
      ['awaitGuest', 'intakeAgent'],
    )
    .addEdge('awaitGuest', 'loadIntake')
    .addConditionalEdges(
      'planner',
      (s) => (wantsTool(s, lookupNames) ? 'search' : END),
      ['search', END],
    )
    .addEdge('search', 'planner')
    .compile({ checkpointer });
}

export type TravelGraph = ReturnType<typeof buildGraph>;
