// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 The LibreRails contributors

/**
 * Table talk for computer players: they needle each other about the game and
 * answer what people say in the chat.
 *
 * The lines are our own and picked here on the server; nothing anyone types
 * leaves it. This is presentation only. It never touches the engine, so games
 * stay deterministic and replayable whatever the computer players say.
 *
 * Someone who quits hands their seat to the computer, but the seat keeps their
 * name. Those seats play on in silence: we do not put words in people's mouths.
 */

import type { Action, GameState } from '@librerails/core';
import type { Room, Seat } from './room.js';

export interface BanterOptions {
  /** Say a line in a room's chat. */
  readonly say: (room: Room, seat: string, text: string) => void;
  /** Is anyone there to read it? */
  readonly hasAudience: (room: Room) => boolean;
  /** 0 ≤ x < 1. Not the engine's generator: chat is not part of the game. */
  readonly random?: () => number;
  readonly now?: () => number;
}

/** Least time between remarks nobody asked for; answers to people don't wait for it. */
export const REMARK_GAP_MS = 8000;
/** How long a computer player "types": this, plus up to as much again. */
export const TYPING_MS = 700;
/** Chance that whoever was needled answers back. */
const RETORT_CHANCE = 0.5;
/** Lines not to say again until this many others have been. */
const NO_REPEAT = 8;

/** `{you}` is who the line is aimed at, `{money}` what a delivery paid. */
const LINES = {
  delivered: [
    '{money} in the bank. Take notes, {you}.',
    'Signed, sealed, delivered. {money}, thank you very much.',
    'Another {money}. Is anyone else playing, or is it just me?',
    'That is how you run a railway, {you}. {money}!',
    'Right on time, unlike {you}.',
  ],
  heckleDelivery: [
    'Only {money}, {you}? I drop more than that behind the seats.',
    'Enjoy your {money}, {you}. It will not last.',
    'Even a stopped clock delivers twice a day, {you}.',
    'Wow, {you} found the right city. Somebody ring the bell.',
  ],
  upgraded: [
    'New engine! Try to keep up, {you}.',
    'Hear that whistle, {you}? That is me overtaking you.',
    'Fresh paint, bigger boiler. Worried yet, {you}?',
  ],
  heckleUpgrade: [
    'A shiny new train, {you}, and still nowhere to go.',
    'You can polish it all you like, {you}. It still has you driving.',
  ],
  building: [
    'Nice track, {you}. Did you draw it with your eyes shut?',
    'I would build there too, {you}, if I wanted to lose.',
    'Straight lines, {you}. Look into them.',
    'I have seen spaghetti with a better route plan than yours, {you}.',
  ],
  heckleSale: [
    'Selling the rails, {you}? Bold strategy.',
    'I will give you two buttons and a biscuit for that track, {you}.',
  ],
  retort: [
    'Big talk from someone who gets lost on a loop line, {you}.',
    'Keep chatting, {you}. I will be over here winning.',
    'I would answer that, {you}, but my train is leaving. On time.',
    'Funny, {you}. Your timetable is the better joke, though.',
    'Save your steam for the hills, {you}.',
  ],
  won: [
    'And that is the end of the line! Good game, everyone.',
    'All change, please: this railway has a new boss. Good game!',
  ],
  lost: [
    'Good game, {you}. I want a rematch.',
    'Well played, {you}. I blame the signals.',
  ],
  hello: [
    'Hello {you}! Ready to lose politely?',
    'Hi {you}. Mind the gap between your score and mine.',
    'All aboard, {you}!',
  ],
  thanks: [
    'Why, thank you, {you}. I will still beat you.',
    'Kind of you, {you}. Flattery gets you no track discount.',
    'Careful, {you}, compliments make me build faster.',
  ],
  insulted: [
    'Ouch, {you}. I am made of numbers and even I felt that.',
    'Is that the best you have got, {you}? My brakes squeal louder.',
    'Say it with deliveries, {you}.',
  ],
  hurry: [
    'Me, slow? I have been waiting for you, {you}.',
    'I am going as fast as my boiler allows, {you}!',
    'Good railways take time, {you}. Mine just takes less.',
  ],
  question: [
    'Trade secret, {you}.',
    'If I told you that, {you}, you might start winning.',
    'Ask me again when I have finished winning, {you}.',
    'Good question, {you}. The answer is probably "more track".',
  ],
  bye: ['Safe travels, {you}!', 'Leaving already, {you}? I was just warming up.'],
  ahead: [
    'Lovely chat, {you}. Now look at my bank balance.',
    'Talk is cheap, {you}, which is handy, given your cash.',
    'Noted, {you}. The view is great from up here, by the way.',
  ],
  behind: [
    'Enjoy the lead while it lasts, {you}.',
    'I am letting you win, {you}. It makes the ending better.',
    'Laugh now, {you}. I have a plan. Mostly.',
  ],
  even: [
    'We will see about that, {you}.',
    'Less chat, more track, {you}!',
    'I heard that, {you}. My train heard it too.',
  ],
} as const satisfies Record<string, readonly string[]>;

export type Mood = keyof typeof LINES;

/** What someone is getting at, by a few telling words; null when it could be anything. */
export function moodOf(text: string): Mood | null {
  const t = text.toLowerCase();
  if (/\b(bye|goodbye|good ?night|gtg|see you|cya)\b/.test(t)) return 'bye';
  if (/\b(slow|slowpoke|hurry|faster|waiting|come on|speed up)\b/.test(t)) return 'hurry';
  // Before praise: "not good" and "you're no good" are no compliment.
  if (/\b(suck|sucks|(?<!not )bad|worst|terrible|stupid|dumb|loser|losers|losing|lose|noob|trash|garbage|cheat|cheater|cheating|boo|not good|no good|hate|beat you|crush)\b/.test(t))
    return 'insulted';
  if (/\b(nice|good|great|well played|wp|gg|thanks|thank you|awesome|cool|love|wow|congrats)\b/.test(t)) return 'thanks';
  if (/\b(hi|hello|hey|hiya|howdy|yo|morning|evening)\b/.test(t)) return 'hello';
  if (t.includes('?')) return 'question';
  return null;
}

interface RoomTalk {
  lastRemark: number;
  readonly recent: string[];
  /** The answer being typed to a person. */
  answer?: ReturnType<typeof setTimeout>;
  /** One computer player answering another. */
  retort?: ReturnType<typeof setTimeout>;
}

/** Computer players who talk: those added as such, not seats people left. */
const talkers = (room: Room): Seat[] => room.seats.filter((s) => s.bot && s.botLevel !== undefined);

/** Who a message is meant for: by full name, else by a word of it ("Betty" for Boxcar Betty). */
function namedIn(text: string, bots: readonly Seat[]): Seat | undefined {
  const lower = text.toLowerCase();
  // Longest name first: "Computer 12" also contains "Computer 1".
  const full = [...bots].sort((a, b) => b.name.length - a.name.length).find((s) => lower.includes(s.name.toLowerCase()));
  if (full) return full;
  const said = new Set(lower.split(/[^\p{L}\p{N}]+/u));
  return bots.find((s) => s.name.toLowerCase().split(/[^\p{L}\p{N}]+/u).some((w) => w.length > 2 && said.has(w)));
}

export class Banter {
  private readonly rooms = new Map<string, RoomTalk>();
  private readonly random: () => number;
  private readonly now: () => number;

  constructor(private readonly opts: BanterOptions) {
    this.random = opts.random ?? Math.random;
    this.now = opts.now ?? Date.now;
  }

  /** Drop anything still being typed (shutdown, tests). */
  close(): void {
    for (const t of this.rooms.values()) {
      clearTimeout(t.answer);
      clearTimeout(t.retort);
    }
    this.rooms.clear();
  }

  /** A person said something: one of the computer players answers. */
  heard(room: Room, from: string, text: string): void {
    const bots = talkers(room);
    if (bots.length === 0) return;
    const speaker = namedIn(text, bots) ?? this.pick(bots);
    const talk = this.talk(room);
    // Someone typing several messages in a row gets one answer, to the last.
    clearTimeout(talk.answer);
    talk.answer = this.later(() => {
      talk.answer = undefined;
      this.say(room, speaker.id, moodOf(text) ?? this.standing(room, speaker.id, from), from);
    });
  }

  /** Something happened in the game: a computer player may have a remark. */
  played(room: Room, before: GameState, action: Action, after: GameState): void {
    const bots = talkers(room);
    if (bots.length === 0 || !this.opts.hasAudience(room)) return;

    if (after.winner && !before.winner) {
      const winner = bots.find((s) => s.id === after.winner);
      if (winner) this.say(room, winner.id, 'won', winner.id);
      else this.say(room, this.pick(bots).id, 'lost', after.winner);
      return;
    }

    // They tease each other, not the people at the table.
    const actor = bots.find((s) => s.id === action.player);
    const rivals = bots.filter((s) => s.id !== action.player);
    if (!actor || rivals.length === 0) return;
    if (this.now() - this.talk(room).lastRemark < REMARK_GAP_MS) return;

    const rival = this.pick(rivals);
    const boast = this.random() < 0.5;
    switch (action.type) {
      case 'UNLOAD': {
        if (this.random() >= 0.6) return;
        const cash = (g: GameState): number => g.players.find((p) => p.id === actor.id)?.cash ?? 0;
        const money = `$${cash(after) - cash(before)}`;
        if (boast) this.remark(room, actor, 'delivered', rival, money);
        else this.remark(room, rival, 'heckleDelivery', actor, money);
        return;
      }
      case 'UPGRADE_TRAIN':
        if (boast) this.remark(room, actor, 'upgraded', rival);
        else this.remark(room, rival, 'heckleUpgrade', actor);
        return;
      case 'SELL_TRACK':
        this.remark(room, rival, 'heckleSale', actor);
        return;
      case 'BUILD_TRACK':
        // One turn lays many segments, so only now and then.
        if (this.random() < 0.04) this.remark(room, rival, 'building', actor);
        return;
      default:
        return;
    }
  }

  /** Needle another computer player, who may answer back, once. */
  private remark(room: Room, speaker: Seat, mood: Mood, target: Seat, money?: string): void {
    const talk = this.talk(room);
    talk.lastRemark = this.now();
    this.say(room, speaker.id, mood, target.id, money);
    if (this.random() >= RETORT_CHANCE) return;
    clearTimeout(talk.retort);
    talk.retort = this.later(() => {
      talk.retort = undefined;
      this.say(room, target.id, 'retort', speaker.id);
    });
  }

  /** How the speaker stands against someone, when their message gives no lead. */
  private standing(room: Room, speaker: string, other: string): Mood {
    const cash = (id: string): number | undefined => room.game?.players.find((p) => p.id === id)?.cash;
    const mine = cash(speaker);
    const theirs = cash(other);
    if (mine === undefined || theirs === undefined || mine === theirs) return 'even';
    return mine > theirs ? 'ahead' : 'behind';
  }

  private say(room: Room, speaker: string, mood: Mood, target: string, money = ''): void {
    // Things may have changed while they were typing.
    if (!talkers(room).some((s) => s.id === speaker)) return;
    const you = room.seats.find((s) => s.id === target)?.name;
    if (you === undefined) return;
    const { recent } = this.talk(room);
    const all: readonly string[] = LINES[mood];
    const fresh = all.filter((l) => !recent.includes(l));
    const line = this.pick(fresh.length > 0 ? fresh : all);
    recent.push(line);
    if (recent.length > NO_REPEAT) recent.shift();
    this.opts.say(room, speaker, line.replace(/\{(you|money)\}/g, (_, k: string) => (k === 'you' ? you : money)));
  }

  private talk(room: Room): RoomTalk {
    let t = this.rooms.get(room.id);
    if (!t) this.rooms.set(room.id, (t = { lastRemark: -Infinity, recent: [] }));
    return t;
  }

  private later(fn: () => void): ReturnType<typeof setTimeout> {
    const timer = setTimeout(fn, TYPING_MS * (1 + this.random()));
    timer.unref?.();
    return timer;
  }

  private pick<T>(list: readonly T[]): T {
    return list[Math.floor(this.random() * list.length)]!;
  }
}
