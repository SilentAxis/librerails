// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 The LibreRails contributors

/**
 * Maps saved on the game server. There are no accounts: saving a map gives
 * back a key, kept here in this browser, that is needed to change or delete it.
 */

import { forPlay } from '@librerails/mapfmt';
import { openMapFile, type EditDoc } from './mapEdit';

const KEYS = 'librerails:map-keys';
const NAME_KEY = 'librerails:name';

export interface ServerMapInfo {
  readonly id: string;
  readonly name: string;
  readonly imported?: boolean;
  readonly custom?: boolean;
  readonly author?: string;
}

function readKeys(): Record<string, string> {
  try {
    const v: unknown = JSON.parse(localStorage.getItem(KEYS) ?? '{}');
    return v && typeof v === 'object' ? (v as Record<string, string>) : {};
  } catch {
    return {};
  }
}

function writeKeys(keys: Record<string, string>): void {
  localStorage.setItem(KEYS, JSON.stringify(keys));
}

/** True when this browser saved the map and may change it. */
export function ownsMap(id: string): boolean {
  return typeof readKeys()[id] === 'string';
}

async function failure(res: Response): Promise<Error> {
  let msg = `the server said ${res.status}`;
  try {
    const body = (await res.json()) as { error?: string };
    if (body.error) msg = body.error;
  } catch {
    /* no reason given */
  }
  return new Error(msg[0]!.toUpperCase() + msg.slice(1));
}

/**
 * Save a map: as a change to `serverId` when this browser holds its key,
 * otherwise as a new map. Returns the id it is saved under.
 */
export async function saveMap(doc: EditDoc, serverId: string | null): Promise<{ id: string; name: string }> {
  const body = JSON.stringify({ map: forPlay(doc), author: localStorage.getItem(NAME_KEY) ?? '' });
  const headers = { 'content-type': 'application/json' };
  const keys = readKeys();
  const key = serverId ? keys[serverId] : undefined;
  if (serverId && key) {
    const res = await fetch(`/api/maps/${encodeURIComponent(serverId)}`, {
      method: 'PUT',
      headers: { ...headers, authorization: `Bearer ${key}` },
      body,
    });
    if (res.ok) return (await res.json()) as { id: string; name: string };
    // Gone from the server (deleted, or a different server): save it anew.
    if (res.status !== 404) throw await failure(res);
    delete keys[serverId];
    writeKeys(keys);
  }
  const res = await fetch('/api/maps', { method: 'POST', headers, body });
  if (!res.ok) throw await failure(res);
  const made = (await res.json()) as { id: string; key: string; name: string };
  writeKeys({ ...readKeys(), [made.id]: made.key });
  return { id: made.id, name: made.name };
}

/**
 * Save a map over another one this browser saved before, keeping that map's
 * id (and so its place in the list of maps). Unlike `saveMap`, never saves
 * it as a new map instead: if the old one cannot be changed, this fails.
 */
export async function replaceMap(doc: EditDoc, id: string): Promise<{ id: string; name: string }> {
  const key = readKeys()[id];
  if (!key) throw new Error('This browser did not save that map, so it cannot replace it');
  const res = await fetch(`/api/maps/${encodeURIComponent(id)}`, {
    method: 'PUT',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
    body: JSON.stringify({ map: forPlay(doc), author: localStorage.getItem(NAME_KEY) ?? '' }),
  });
  if (!res.ok) throw await failure(res);
  return (await res.json()) as { id: string; name: string };
}

/** The maps on this server that this browser saved, and so may replace. */
export async function ownedMaps(): Promise<ServerMapInfo[]> {
  return (await listMaps()).filter((m) => ownsMap(m.id));
}

export async function deleteMap(id: string): Promise<void> {
  const keys = readKeys();
  const key = keys[id];
  if (!key) throw new Error('This browser did not save that map, so it cannot delete it');
  const res = await fetch(`/api/maps/${encodeURIComponent(id)}`, {
    method: 'DELETE',
    headers: { authorization: `Bearer ${key}` },
  });
  if (!res.ok && res.status !== 404) throw await failure(res);
  delete keys[id];
  writeKeys(keys);
}

/** The maps on this server that can be opened in the editor (not imported ones). */
export async function listMaps(): Promise<ServerMapInfo[]> {
  const res = await fetch('/api/maps');
  if (!res.ok) throw await failure(res);
  return ((await res.json()) as ServerMapInfo[]).filter((m) => !m.imported);
}

/** Fetch a map to edit, with its water filled back in. */
export async function fetchMap(id: string): Promise<EditDoc> {
  const res = await fetch(`/api/maps/${encodeURIComponent(id)}`);
  if (!res.ok) throw await failure(res);
  return openMapFile(await res.text());
}
