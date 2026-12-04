import {
  BASE_INTERESTS,
  BRIEF_CONFIRMED_MESSAGE,
  IntakeComponent,
  interestsAnswer,
  type ChatBackend,
  type TripBriefProps,
} from '@travel-agent/shared';
import { expandSteps, type Scenario } from './scenario.js';
import type { ChatSession, Phase, ToolCall, TurnResult } from './types.js';

export type TaggedToolCall = ToolCall & { phase: Phase; turn: number };

export interface TurnRecord {
  say: string;
  phase: Phase;
  text: string;
  components: string[];
  traceId?: string;
  error?: string;
}

export interface RunMetadata {
  backend: ChatBackend;
  scenarioId: string;
  conversationId: string;
  briefConfirmed: boolean;
  /** The last brief the agent showed, confirmed or not. */
  brief?: TripBriefProps;
  componentsShown: string[];
  toolCalls: TaggedToolCall[];
  turns: TurnRecord[];
  traceIds: string[];
}

export interface RunResult {
  output: string;
  metadata: RunMetadata;
  error?: string;
}

/**
 * Replays a scenario through one backend's session. Every backend gets the same
 * scripted turns; the first failed turn stops the run and makes it an error.
 */
export async function runScenario(
  session: ChatSession,
  scenario: Scenario,
): Promise<RunResult> {
  const metadata: RunMetadata = {
    backend: session.backend,
    scenarioId: scenario.id,
    conversationId: session.conversationId,
    briefConfirmed: false,
    componentsShown: [],
    toolCalls: [],
    turns: [],
    traceIds: [],
  };
  let phase: Phase = 'intake';
  let last: TurnResult | undefined;
  const result = (error?: string): RunResult => ({
    output: last?.text ?? '',
    metadata,
    ...(error && { error }),
  });

  try {
    await session.start(scenario.guest);
  } catch (err) {
    return result(`start failed: ${message(err)}`);
  }

  const send = async (
    text: string,
    answer?: Parameters<ChatSession['send']>[1],
  ): Promise<string | undefined> => {
    const turn = metadata.turns.length;
    const res = await session.send(text, answer);
    last = res;
    metadata.turns.push({
      say: text,
      phase,
      text: res.text,
      components: res.components.map((c) => c.name),
      ...(res.traceId && { traceId: res.traceId }),
      ...(res.error && { error: res.error }),
    });
    if (res.traceId) metadata.traceIds.push(res.traceId);
    for (const call of res.toolCalls)
      metadata.toolCalls.push({ ...call, phase, turn });
    for (const c of res.components) {
      metadata.componentsShown.push(c.name);
      if (c.name === IntakeComponent.TripBrief) metadata.brief = c.props;
    }
    return (
      res.error &&
      `turn ${turn} (${JSON.stringify(text.slice(0, 60))}): ${res.error}`
    );
  };

  for (const step of expandSteps(scenario)) {
    let error: string | undefined;
    if ('say' in step) {
      error = await send(step.say);
    } else if ('interests' in step) {
      const picker = last?.components.find(
        (c) => c.name === IntakeComponent.InterestPicker,
      );
      if (!picker || picker.name !== IntakeComponent.InterestPicker) continue;
      const offered = [
        ...BASE_INTERESTS.map((i) => i.label),
        ...picker.props.extras.map((e) => e.label),
      ];
      const labels = step.interests.length
        ? step.interests
        : offered.slice(0, 2);
      error = await send(interestsAnswer(labels), {
        type: 'interests',
        labels,
      });
    } else {
      const brief = [...(last?.components ?? [])]
        .reverse()
        .find((c) => c.name === IntakeComponent.TripBrief);
      if (!brief || brief.name !== IntakeComponent.TripBrief)
        return result(
          'confirm: the agent showed no trip brief on the last turn',
        );
      try {
        await session.confirmTrip(brief.props);
      } catch (err) {
        return result(`confirm failed: ${message(err)}`);
      }
      metadata.briefConfirmed = true;
      phase = 'planner';
      error = await send(BRIEF_CONFIRMED_MESSAGE, { type: 'confirm' });
    }
    if (error) return result(error);
  }
  return result();
}

function message(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
