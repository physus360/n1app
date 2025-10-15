import React, { useState, useEffect, useRef } from "react";
import {
  BrowserRouter as Router,
  Routes,
  Route,
  Navigate,
  useNavigate,
  Link,
  useLocation,
} from "react-router-dom";

/*************************************************
 * N1App.jsx — v1.0.8 (server-sync edition)
 * - Lobby-only chime with priming overlay + banner
 * - ETA display instead of Waiting
 * - Lobby/Login/Doctor: no nav bar
 * - Admin/Super-Admin: nav bar with Logout only (and logo)
 * - Logo image used instead of text headers (expects /public/logo.png)
 * - NEW: Admin Token Printer — sequential token numbers per room,
 *        independent of the doctor queue. Does not affect now/next/status.
 *************************************************/

const APP_VERSION = "1.0.9.3-server";
const ROOM_IDS = ["R01", "R02", "R03", "R04", "R05"];
const STORAGE_KEY = "n1_state_v1";
const API_URL = "/N1/api.php";

/**********************
 * Helpers
 **********************/
function ensureSchema(s) {
  const state = s || {};
  return {
    assigned: state.assigned || Object.fromEntries(ROOM_IDS.map((r) => [r, null])),
    sessions: state.sessions || Object.fromEntries(ROOM_IDS.map((r) => [r, null])),
    nowServing: state.nowServing || Object.fromEntries(ROOM_IDS.map((r) => [r, null])),
    upNext: state.upNext || Object.fromEntries(ROOM_IDS.map((r) => [r, null])),
    queues: state.queues || Object.fromEntries(ROOM_IDS.map((r) => [r, []])),
    customCall: state.customCall || Object.fromEntries(ROOM_IDS.map((r) => [r, null])),
    status: state.status || Object.fromEntries(ROOM_IDS.map((r) => [r, "AVAILABLE"])),
    doctorDirectory: state.doctorDirectory || {},
    roomCredentials:
      state.roomCredentials ||
      Object.fromEntries(
        ROOM_IDS.map((r) => [
          r,
          { username: `room_${r.toLowerCase()}`, password: `room_${r.toLowerCase()}` },
        ])
      ),
    chime:
      state.chime || {
        enabled: true,
        doNotDisturb: false,
        dndStart: "22:00",
        dndEnd: "07:00",
        minGapSec: 3,
        volume: 0.25,
      },
    consultDurations: state.consultDurations || Object.fromEntries(ROOM_IDS.map((r) => [r, []])),
    lastServeAt: state.lastServeAt || Object.fromEntries(ROOM_IDS.map((r) => [r, 0])),
    // NEW: per-room token printer counters (independent of patient queue)
    printCounters: state.printCounters || Object.fromEntries(ROOM_IDS.map((r) => [r, 0])),
    _updatedAt: state._updatedAt || 0,
  };
}

function loadState() {
  try {
    return ensureSchema(JSON.parse(localStorage.getItem(STORAGE_KEY)) || {});
  } catch {
    return ensureSchema({});
  }
}
function saveState(next) {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
}

async function fetchServerState() {
  const res = await fetch(`${API_URL}?action=get`, { cache: "no-store" });
  return ensureSchema(await res.json());
}
async function pushServerState(next) {
  await fetch(`${API_URL}?action=set`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(next),
  });
}
function saveAndSync(next) {
  saveState(next);
  pushServerState(next).catch(() => {});
}

function parseHM(str) {
  const [h, m] = (str || "00:00").split(":").map((x) => parseInt(x, 10));
  return { h: isNaN(h) ? 0 : h, m: isNaN(m) ? 0 : m };
}
function inQuietHours(dndStart, dndEnd, date = new Date()) {
  const { h: sh, m: sm } = parseHM(dndStart);
  const { h: eh, m: em } = parseHM(dndEnd);
  const mins = date.getHours() * 60 + date.getMinutes();
  const start = sh * 60 + sm;
  const end = eh * 60 + em;
  if (start === end) return false;
  if (start < end) return mins >= start && mins < end;
  return mins >= start || mins < end;
}

/**********************
 * Chime hook (Lobby only)
 **********************/
function useChime(settings) {
  const ctxRef = useRef(null);
  const lastRef = useRef(0);
  const readyRef = useRef(false);

  const prime = async () => {
    try {
      if (!ctxRef.current) ctxRef.current = new (window.AudioContext || window.webkitAudioContext)();
      if (ctxRef.current?.state === "suspended") await ctxRef.current.resume();
      readyRef.current = true;
    } catch {}
  };

  useEffect(() => {
    prime();
    const onFirst = () => prime();
    window.addEventListener("click", onFirst, { once: true });
    window.addEventListener("keydown", onFirst, { once: true });
    return () => {
      window.removeEventListener("click", onFirst);
      window.removeEventListener("keydown", onFirst);
    };
  }, []);

  const play = (type = "CALLING", opts = {}) => {
    if (!settings?.enabled) return;
    if (settings?.doNotDisturb && inQuietHours(settings?.dndStart, settings?.dndEnd)) return;
    const now = Date.now();
    if (!opts.force && now - lastRef.current < (settings?.minGapSec ?? 3) * 1000) return;
    lastRef.current = now;

    try {
      if (!ctxRef.current) ctxRef.current = new (window.AudioContext || window.webkitAudioContext)();
      const ctx = ctxRef.current;
      if (ctx.state === "suspended") return;

      const vol = ctx.createGain();
      vol.gain.value = settings?.volume ?? 0.25;
      vol.connect(ctx.destination);
      const beep = (t, f) => {
        const o = ctx.createOscillator();
        o.type = "sine";
        o.frequency.value = f;
        o.connect(vol);
        o.start(t);
        o.stop(t + 0.15);
      };
      const t0 = ctx.currentTime + 0.01;
      beep(t0, type === "RECALL" ? 980 : 880);
      if (type === "RECALL") beep(t0 + 0.25, 980);
    } catch {}
  };

  return { play, prime, readyRef };
}

/**********************
 * Lobby (public, no nav; owns the chime)
 **********************/
function Lobby() {
  const [state, setState] = useState(loadState());
  const [nowStr, setNowStr] = useState(new Date().toLocaleTimeString());
  const lastUpdateRef = useRef(state._updatedAt || 0);
  const prevRef = useRef(state);
  const [flash, setFlash] = useState({});
  const { play, prime, readyRef } = useChime(state.chime);
  const [showSoundBanner, setShowSoundBanner] = useState(false);

  // clock
  useEffect(() => {
    const t = setInterval(() => setNowStr(new Date().toLocaleTimeString()), 1000);
    return () => clearInterval(t);
  }, []);

  // poll + chime
  useEffect(() => {
    let stop = false;

    const detectAndChime = (prev, next) => {
      ROOM_IDS.forEach((r) => {
        const prevStatus = prev.status?.[r];
        const nextStatus = next.status?.[r];
        const prevCustom = prev.customCall?.[r];
        const nextCustom = next.customCall?.[r];
        const prevNow = prev.nowServing?.[r];
        const nextNow = next.nowServing?.[r];
        let kind = null;
        if (prevStatus !== nextStatus) {
          if (nextStatus === "CALLING") kind = "CALLING";
          if (nextStatus === "RECALL") kind = "RECALL";
        }
        if (!kind && prevCustom !== nextCustom && nextCustom != null) kind = "CALLING";
        if (!kind && prevNow !== nextNow && nextNow != null) kind = "CALLING";
        if (kind) {
          if (!readyRef.current) setShowSoundBanner(true);
          play(kind, { force: true });
          setFlash((f) => ({ ...f, [r]: Date.now() }));
          setTimeout(() => {
            setFlash((f) => {
              const copy = { ...f };
              if (copy[r] && Date.now() - copy[r] > 800) delete copy[r];
              return copy;
            });
          }, 900);
        }
      });
    };

    const poll = async () => {
      try {
        const server = await fetchServerState();
        if (server._updatedAt !== lastUpdateRef.current) {
          lastUpdateRef.current = server._updatedAt;
          detectAndChime(prevRef.current, server);
          prevRef.current = server;
          setState(server);
          saveState(server);
        }
      } catch {}
      if (!stop) setTimeout(poll, 1200);
    };

    poll();
    return () => {
      stop = true;
    };
  }, [play, readyRef]);

  // banner auto-hide when primed
  useEffect(() => {
    if (readyRef.current) setShowSoundBanner(false);
  }, [readyRef.current]);

  const onEnableSound = async () => {
    await prime();
    setShowSoundBanner(false);
  };

  const rows = ROOM_IDS.filter((id) => state.assigned[id]).map((id) => {
    const queue = state.queues[id] || [];
    const durations = state.consultDurations?.[id] || [];
    const avg = durations.length ? durations.reduce((a, b) => a + b, 0) / durations.length : 5 * 60 * 1000;
    const MAX_ETA_MIN = 25;
    let etaMin = Math.ceil((avg / 60000) * queue.length);
    etaMin = Math.max(0, Math.min(MAX_ETA_MIN, etaMin));
    return {
      id,
      doctor: state.assigned[id],
      status: state.status[id] === "PAUSED" ? "ON BREAK" : state.status[id],
      now: state.customCall[id] ?? state.nowServing[id],
      next: state.upNext[id],
      etaMin,
      custom: state.customCall[id],
    };
  });

  return (
    <div className="min-h-screen w-full bg-black text-white relative">
      {/* Header with logo */}
      <div className="w-full bg-blue-600 px-4 py-3 flex items-center justify-between">
        <img src="/logo.png" alt="N1 Logo" className="h-8" />
        <div className="text-sm opacity-90">{nowStr}</div>
      </div>

      {/* Enable sound banner */}
      {showSoundBanner && (
        <div className="w-full bg-amber-400 text-black px-4 py-3">
          <div className="max-w-6xl mx-auto flex items-center justify-between">
            <div className="font-medium">Sound is off. Click “Enable sound” once to allow announcements.</div>
            <button onClick={onEnableSound} className="px-3 py-1 rounded bg-black text-white">Enable sound</button>
          </div>
        </div>
      )}

      {/* Overlay prompt if not ready */}
      {!readyRef.current && (
        <button onClick={onEnableSound} className="absolute inset-0 w-full h-full flex items-center justify-center bg-black/70 backdrop-blur-sm">
          <div className="px-6 py-4 rounded-2xl bg-white text-black shadow">
            <div className="text-lg font-semibold">Enable Lobby Sound</div>
            <div className="text-sm opacity-80 mb-2">Click anywhere to allow chime playback on this device.</div>
            <div className="inline-flex items-center gap-2 px-3 py-1 rounded bg-blue-600 text-white">Enable sound</div>
          </div>
        </button>
      )}

      {/* Table */}
      <div className="max-w-6xl mx-auto p-4">
        <div className="grid grid-cols-12 border-b border-white/20 pb-2 mb-3">
          <div className="col-span-3 text-lg font-bold">ROOM</div>
          <div className="col-span-6 text-lg font-bold">DOCTOR / DEPARTMENT</div>
          <div className="col-span-3 text-lg font-bold">TOKEN</div>
        </div>

        {rows.length === 0 ? (
          <div className="text-center py-16 text-white/70">No rooms are currently assigned.</div>
        ) : (
          <div className="space-y-3">
            {rows.map((r) => {
              const isFlash = !!flash[r.id];
              return (
                <div
                  key={r.id}
                  className={
                    "grid grid-cols-12 items-center rounded-2xl border p-4 bg-white/5 transition-shadow " +
                    (isFlash ? "border-blue-400 shadow-[0_0_0_3px_rgba(59,130,246,0.5)]" : "border-white/10")
                  }
                >
                  <div className="col-span-3">
                    <div className="text-2xl font-extrabold tracking-wider">{r.id}</div>
                    <div className="mt-1 text-white/70 text-sm">Status: {r.status}</div>
                  </div>
                  <div className="col-span-6">
                    <div className="text-2xl font-semibold leading-tight">{r.doctor?.name}</div>
                    <div className="text-white/80">{r.doctor?.department || "General"}</div>
                    <div className="text-sm text-white/70 mt-1">Estimated Time ~{r.etaMin} min (approx.)</div>
                  </div>
                  <div className="col-span-3">
                    <div className="text-4xl font-black flex items-center gap-2">
                      {r.now ?? "—"}
                      {r.custom && (
                        <span className="text-xs px-2 py-0.5 rounded bg-purple-600/30 border border-purple-400/40">Custom</span>
                      )}
                    </div>
                    <div className="mt-1 text-lg">
                      {r.next ? (
                        <span className="text-yellow-300">Up Next: {r.next}</span>
                      ) : (
                        <span className="text-white/50">Up Next: —</span>
                      )}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}

/**********************
 * Super-Admin Portal (directory + chime + credentials)
 **********************/
function SuperAdminPortal() {
  const [state, setState] = useState(loadState());
  const [name, setName] = useState("");
  const [specialty, setSpecialty] = useState("");

  useEffect(() => {
    const poll = setInterval(async () => setState(await fetchServerState()), 2000);
    return () => clearInterval(poll);
  }, []);

  const addDoctor = () => {
    const n = name.trim();
    if (!n) return;
    const id = `doc_${Date.now()}`;
    const next = {
      ...state,
      doctorDirectory: {
        ...state.doctorDirectory,
        [id]: { id, name: n, specialty: specialty.trim(), active: true },
      },
    };
    const withTs = ensureSchema({ ...next, _updatedAt: Date.now() });
    saveAndSync(withTs);
    setState(withTs);
    setName("");
    setSpecialty("");
  };

  const editDoctor = (id) => {
    const d = state.doctorDirectory[id];
    if (!d) return;
    const namePrompt = prompt("Name", d.name);
    const newName = namePrompt ?? d.name;
    const specPrompt = prompt("Specialty", d.specialty ?? "");
    const newSpec = specPrompt ?? (d.specialty ?? "");
    const next = {
      ...state,
      doctorDirectory: {
        ...state.doctorDirectory,
        [id]: { ...d, name: newName, specialty: newSpec },
      },
    };
    const withTs = ensureSchema({ ...next, _updatedAt: Date.now() });
    saveAndSync(withTs);
    setState(withTs);
  };

  const toggleActive = (id, active) => {
    const d = state.doctorDirectory[id];
    if (!d) return;
    const next = {
      ...state,
      doctorDirectory: {
        ...state.doctorDirectory,
        [id]: { ...d, active },
      },
    };
    const withTs = ensureSchema({ ...next, _updatedAt: Date.now() });
    saveAndSync(withTs);
    setState(withTs);
  };

  const deleteDoctor = (id) => {
    const assignedSomewhere = ROOM_IDS.some((r) => state.assigned[r]?.id === id);
    if (assignedSomewhere) {
      alert("Cannot delete: Doctor is currently assigned to a room.");
      return;
    }
    const next = { ...state };
    delete next.doctorDirectory[id];
    const withTs = ensureSchema({ ...next, _updatedAt: Date.now() });
    saveAndSync(withTs);
    setState(withTs);
  };

  const saveCred = (roomId, field, value) => {
    const next = {
      ...state,
      roomCredentials: {
        ...state.roomCredentials,
        [roomId]: { ...state.roomCredentials[roomId], [field]: value },
      },
    };
    const withTs = ensureSchema({ ...next, _updatedAt: Date.now() });
    saveAndSync(withTs);
    setState(withTs);
  };

  const updateChime = (patch) => {
    const next = { ...state, chime: { ...state.chime, ...patch } };
    const withTs = ensureSchema({ ...next, _updatedAt: Date.now() });
    saveAndSync(withTs);
    setState(withTs);
  };

  const testChime = () => {
    try {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      const ctx = new Ctx();
      const vol = ctx.createGain();
      vol.gain.value = state.chime?.volume ?? 0.25;
      vol.connect(ctx.destination);
      const beep = (t, f) => {
        const o = ctx.createOscillator();
        o.type = "sine";
        o.frequency.value = f;
        o.connect(vol);
        o.start(t);
        o.stop(t + 0.15);
      };
      const t0 = ctx.currentTime + 0.01;
      beep(t0, 880);
      beep(t0 + 0.25, 880);
    } catch {}
  };

  const doctors = Object.values(state.doctorDirectory);

  return (
    <div className="min-h-screen bg-neutral-50 text-neutral-900 p-6">
      <div className="max-w-5xl mx-auto space-y-6">
        <h1 className="sr-only">Super-Admin</h1>

        {/* Doctor Directory */}
        <div className="rounded-xl border bg-white p-4 shadow-sm">
          <div className="flex items-center justify-between mb-3">
            <img src="/logo.png" alt="N1 Logo" className="h-6" />
            <h2 className="font-semibold">Doctor Directory</h2>
          </div>
          <div className="flex flex-wrap gap-2 mb-3">
            <input className="border rounded px-2 py-1 flex-1" placeholder="Name" value={name} onChange={(e) => setName(e.target.value)} />
            <input className="border rounded px-2 py-1 flex-1" placeholder="Specialty (optional)" value={specialty} onChange={(e) => setSpecialty(e.target.value)} />
            <button className="px-3 py-1 bg-green-600 text-white rounded" onClick={addDoctor}>Add</button>
          </div>
          <div className="divide-y">
            {doctors.length === 0 && <div className="py-2 text-sm opacity-70">No doctors yet.</div>}
            {doctors.map((d) => (
              <div key={d.id} className="py-2 flex items-center justify-between">
                <div>
                  <div className="font-medium">{d.name}</div>
                  <div className="text-sm opacity-70">{d.specialty || "General"} • {d.active ? "Active" : "Inactive"}</div>
                </div>
                <div className="flex gap-2">
                  <button className="px-3 py-1 bg-blue-600 text-white rounded" onClick={() => editDoctor(d.id)}>Edit</button>
                  {d.active ? (
                    <button className="px-3 py-1 bg-yellow-600 text-white rounded" onClick={() => toggleActive(d.id, false)}>Deactivate</button>
                  ) : (
                    <button className="px-3 py-1 bg-green-600 text-white rounded" onClick={() => toggleActive(d.id, true)}>Reactivate</button>
                  )}
                  <button className="px-3 py-1 bg-red-600 text-white rounded" onClick={() => deleteDoctor(d.id)}>Delete</button>
                </div>
              </div>
            ))}
          </div>
        </div>

        {/* Chime Settings */}
        <div className="rounded-xl border bg-white p-4 shadow-sm">
          <div className="flex items-center justify-between mb-3">
            <img src="/logo.png" alt="N1 Logo" className="h-6" />
            <h2 className="font-semibold">Chime Settings</h2>
          </div>
          <div className="flex flex-wrap items-end gap-3">
            <label className="flex items-center gap-2">
              <input type="checkbox" checked={!!state.chime?.enabled} onChange={(e) => updateChime({ enabled: e.target.checked })} />
              Enabled
            </label>
            <label className="flex items-center gap-2">
              <span>Volume</span>
              <input type="range" min="0" max="1" step="0.01" value={state.chime?.volume ?? 0.25} onChange={(e) => updateChime({ volume: parseFloat(e.target.value) })} />
              <span className="w-10 text-right">{(state.chime?.volume ?? 0.25).toFixed(2)}</span>
            </label>
            <label className="flex items-center gap-2">
              <input type="checkbox" checked={!!state.chime?.doNotDisturb} onChange={(e) => updateChime({ doNotDisturb: e.target.checked })} />
              Do Not Disturb
            </label>
          </div>
          <div className="flex flex-wrap items-end gap-3 mt-3">
            <label className="flex items-center gap-2">Quiet Hours start
              <input type="time" value={state.chime?.dndStart || "22:00"} onChange={(e) => updateChime({ dndStart: e.target.value })} className="border rounded px-2 py-1" />
            </label>
            <label className="flex items-center gap-2">end
              <input type="time" value={state.chime?.dndEnd || "07:00"} onChange={(e) => updateChime({ dndEnd: e.target.value })} className="border rounded px-2 py-1" />
            </label>
            <label className="flex items-center gap-2">Min gap (sec)
              <input type="number" className="border rounded px-2 py-1 w-20" min={0} value={state.chime?.minGapSec ?? 3} onChange={(e) => updateChime({ minGapSec: Math.max(0, parseInt(e.target.value || "0", 10)) })} />
            </label>
            <button className="px-3 py-1 bg-blue-600 text-white rounded" onClick={testChime}>Test Sound</button>
          </div>
        </div>

        {/* Room Credentials */}
        <div className="rounded-xl border bg-white p-4 shadow-sm">
          <div className="flex items-center justify-between mb-3">
            <img src="/logo.png" alt="N1 Logo" className="h-6" />
            <h2 className="font-semibold">Room Credentials</h2>
          </div>
          <div className="grid md:grid-cols-3 gap-3">
            {ROOM_IDS.map((r) => (
              <div key={r} className="border rounded p-2">
                <div className="font-mono font-semibold mb-1">{r}</div>
                <div className="flex items-center gap-2 mb-2">
                  <span className="text-xs opacity-70">User</span>
                  <input className="border rounded px-2 py-1 w-full text-sm" value={state.roomCredentials[r].username} onChange={(e) => saveCred(r, "username", e.target.value)} />
                </div>
                <div className="flex items-center gap-2">
                  <span className="text-xs opacity-70">Pass</span>
                  <input className="border rounded px-2 py-1 w-full text-sm" value={state.roomCredentials[r].password} onChange={(e) => saveCred(r, "password", e.target.value)} />
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}

/**********************
 * Admin Portal (assign + overview + token printer)
 **********************/
function AdminPortal() {
  const [state, setState] = useState(loadState());
  const activeDoctors = Object.values(state.doctorDirectory).filter((d) => d.active);

  useEffect(() => {
    const poll = setInterval(async () => setState(await fetchServerState()), 2000);
    return () => clearInterval(poll);
  }, []);

  const assign = (roomId, doctorId) => {
    const d = state.doctorDirectory[doctorId] || null;
    const next = {
      ...state,
      assigned: {
        ...state.assigned,
        [roomId]: d ? { id: d.id, name: d.name, department: d.specialty || "General" } : null,
      },
      // reset counters/state when (re)assigning
      sessions: { ...state.sessions, [roomId]: null },
      nowServing: { ...state.nowServing, [roomId]: null },
      upNext: { ...state.upNext, [roomId]: null },
      queues: { ...state.queues, [roomId]: [] },
      customCall: { ...state.customCall, [roomId]: null },
      status: { ...state.status, [roomId]: "AVAILABLE" },
      consultDurations: { ...state.consultDurations, [roomId]: [] },
      lastServeAt: { ...state.lastServeAt, [roomId]: 0 },
      // NEW: reset printer counter on assign
      printCounters: { ...state.printCounters, [roomId]: 0 },
    };
    const withTs = ensureSchema({ ...next, _updatedAt: Date.now() });
    saveAndSync(withTs);
    setState(withTs);
  };

  const endSession = (roomId) => {
    const next = {
      ...state,
      assigned: { ...state.assigned, [roomId]: null },
      sessions: { ...state.sessions, [roomId]: null },
      nowServing: { ...state.nowServing, [roomId]: null },
      upNext: { ...state.upNext, [roomId]: null },
      queues: { ...state.queues, [roomId]: [] },
      customCall: { ...state.customCall, [roomId]: null },
      status: { ...state.status, [roomId]: "SESSION ENDED" },
      consultDurations: { ...state.consultDurations, [roomId]: [] },
      lastServeAt: { ...state.lastServeAt, [roomId]: 0 },
      // NEW: reset printer counter on end
      printCounters: { ...state.printCounters, [roomId]: 0 },
    };
    const withTs = ensureSchema({ ...next, _updatedAt: Date.now() });
    saveAndSync(withTs);
    setState(withTs);
  };

  // --- Token printer helpers ---
  const getNextPrintToken = (roomId) => {
    const current = state.printCounters?.[roomId] ?? 0;
    return current + 1;
  };

  const setPrintCounter = (roomId, newValue) => {
    const next = { ...state, printCounters: { ...state.printCounters, [roomId]: newValue } };
    const withTs = ensureSchema({ ...next, _updatedAt: Date.now() });
    saveAndSync(withTs);
    setState(withTs);
  };

// Drop-in replacement
const printTicket = (roomId) => {
  const token = getNextPrintToken(roomId);
  setPrintCounter(roomId, token);

  const doctor = state.assigned[roomId];
  const date = new Date();
  const qrPath = "/N1/qr.png?v=1"; // make sure this file exists and loads

  const html = `<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8" />
  <title>N1 Token</title>
  <style>
    @media print { @page { size: 58mm auto; margin: 6mm; } }
    body { font-family: ui-sans-serif, system-ui, -apple-system, Segoe UI, Roboto, "Helvetica Neue", Arial, "Noto Sans"; }
    .wrap { width: 240px; }
    .logo { text-align:center; margin-bottom: 8px; }
    .logo img { height: 28px; }
    .h1 { font-size: 22px; font-weight: 800; text-align:center; margin: 4px 0; }
    .row { font-size: 12px; margin: 4px 0; display:flex; justify-content: space-between; }
    .muted { color: #666; }
    .center { text-align:center; }
    .big { font-size: 40px; font-weight: 900; text-align:center; margin: 8px 0; }
    .hr { border-top: 1px dashed #999; margin: 6px 0; }
    .qr { text-align:center; margin-top: 6px; }
    .qr img { width: 120px; height: 120px; }
    .hint { font-size: 10px; text-align:center; margin-top: 2px; color:#444; }
  </style>
</head>
<body>
  <div class="wrap">
    <div class="logo"><img src="/logo.png" alt="logo" /></div>
    <div class="h1">N1 Token</div>
    <div class="row"><span>Room</span><strong>${roomId}</strong></div>
    <div class="row"><span>Doctor</span><strong>${doctor ? doctor.name : "—"}</strong></div>
    <div class="hr"></div>
    <div class="big">${token}</div>
    <div class="hr"></div>
    <div class="center muted">${date.toLocaleDateString()} ${date.toLocaleTimeString()}</div>
    <div class="qr">
      <img
        src="${qrPath}"
        alt="Lobby QR"
        onload="setTimeout(function(){ window.print(); window.close(); }, 120)"
        onerror="setTimeout(function(){ window.print(); window.close(); }, 250)"
      />
      <div class="hint">Scan to view live lobby: mna.org.mv/N1/lobby</div>
    </div>
  </div>
</body>
</html>`;

  const w = window.open("", "_blank", "width=320,height=560");
  if (!w) return; // popup blocked
  w.document.open();
  w.document.write(html);
  w.document.close();
};


  return (
    <div className="min-h-screen bg-neutral-50 text-neutral-900 p-6">
      <div className="max-w-5xl mx-auto space-y-6">
        <h1 className="sr-only">Admin</h1>

        <div className="rounded-xl border bg-white p-4 shadow-sm">
          <div className="flex items-center justify-between mb-3">
            <img src="/logo.png" alt="N1 Logo" className="h-6" />
            <h2 className="font-semibold">Assign Doctors</h2>
          </div>
          <div className="grid md:grid-cols-2 gap-3">
            {ROOM_IDS.map((r) => (
              <div key={r} className="flex items-center gap-2">
                <div className="w-12 font-mono">{r}</div>
                <select className="border rounded px-2 py-1 flex-1" value={state.assigned[r]?.id || ""} onChange={(e) => assign(r, e.target.value || null)}>
                  <option value="">— Unassigned —</option>
                  {activeDoctors.map((d) => (
                    <option key={d.id} value={d.id}>{d.name} ({d.specialty || "General"})</option>
                  ))}
                </select>
                <button type="button" className="px-3 py-1 rounded bg-red-600 text-white" onClick={() => endSession(r)}>End</button>
              </div>
            ))}
          </div>
        </div>

        {/* NEW: Token Printer */}
        <div className="rounded-xl border bg-white p-4 shadow-sm">
          <div className="flex items-center justify-between mb-3">
            <img src="/logo.png" alt="N1 Logo" className="h-6" />
            <h2 className="font-semibold">Token Printer (Admin)</h2>
          </div>
          <div className="grid md:grid-cols-2 gap-3">
            {ROOM_IDS.map((r) => (
              <div key={r} className="flex items-center gap-3">
                <div className="w-12 font-mono">{r}</div>
                <div className="text-sm">Next token: <span className="font-semibold">{(state.printCounters?.[r] ?? 0) + 1}</span></div>
                <button className="px-3 py-1 rounded bg-blue-600 text-white" onClick={() => printTicket(r)}>Print Next</button>
                <button className="px-3 py-1 rounded bg-yellow-600 text-white" onClick={() => setPrintCounter(r, 0)}>Reset</button>
              </div>
            ))}
          </div>
          <div className="text-xs opacity-70 mt-2">Printing is independent of the live queue and does not change Now/Next/Status.</div>
        </div>

        <div className="rounded-xl border bg-white p-4 shadow-sm">
          <div className="flex items-center justify-between mb-3">
            <img src="/logo.png" alt="N1 Logo" className="h-6" />
            <h2 className="font-semibold">Room Overview</h2>
          </div>
          <div className="grid grid-cols-12 border-b py-2 font-semibold">
            <div className="col-span-2">Room</div>
            <div className="col-span-4">Assigned</div>
            <div className="col-span-2">Status</div>
            <div className="col-span-2">Now</div>
            <div className="col-span-2">Next</div>
          </div>
          {ROOM_IDS.map((r) => (
            <div key={r} className="grid grid-cols-12 py-2 border-b last:border-b-0">
              <div className="col-span-2 font-mono">{r}</div>
              <div className="col-span-4">{state.assigned[r]?.name || <span className="opacity-60">Unassigned</span>}</div>
              <div className="col-span-2">{state.status[r] === "PAUSED" ? "ON BREAK" : state.status[r]}</div>
              <div className="col-span-2">{state.nowServing[r] ?? "—"}</div>
              <div className="col-span-2">{state.upNext[r] ?? "—"}</div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

/**********************
 * Doctor Portal (no chime here; logout unassigns room)
 **********************/
function DoctorPortal() {
  const [state, setState] = useState(loadState());
  const room = localStorage.getItem("n1_room") || "R01";
  const navigate = useNavigate();

  useEffect(() => {
    const poll = setInterval(async () => setState(await fetchServerState()), 2000);
    return () => clearInterval(poll);
  }, []);

  const setAndSync = (patch) => {
    const withTs = ensureSchema({ ...patch, _updatedAt: Date.now() });
    saveAndSync(withTs);
    setState(withTs);
  };

  const startSession = () => {
    const now = Date.now();
    const next = {
      ...state,
      sessions: { ...state.sessions, [room]: { startedAt: now } },
      nowServing: { ...state.nowServing, [room]: 1 },
      upNext: { ...state.upNext, [room]: 2 },
      queues: { ...state.queues, [room]: [2, 3, 4, 5] },
      status: { ...state.status, [room]: "SESSION STARTED" },
      customCall: { ...state.customCall, [room]: null },
      consultDurations: { ...state.consultDurations, [room]: [] },
      lastServeAt: { ...state.lastServeAt, [room]: now },
    };
    setAndSync(next);
  };

  const endSession = () => {
    const next = {
      ...state,
      sessions: { ...state.sessions, [room]: null },
      nowServing: { ...state.nowServing, [room]: null },
      upNext: { ...state.upNext, [room]: null },
      queues: { ...state.queues, [room]: [] },
      status: { ...state.status, [room]: "SESSION ENDED" },
      customCall: { ...state.customCall, [room]: null },
      consultDurations: { ...state.consultDurations, [room]: [] },
      lastServeAt: { ...state.lastServeAt, [room]: 0 },
    };
    setAndSync(next);
  };

  const nextToken = () => {
    const nowTime = Date.now();
    const last = state.lastServeAt[room] || nowTime;
    const dur = Math.max(0, Math.min(nowTime - last, 20 * 60 * 1000));
    const durations = [...(state.consultDurations[room] || [])];
    durations.push(dur);
    while (durations.length > 5) durations.shift();

    const now = (state.nowServing[room] || 0) + 1;
    const q = [...(state.queues[room] || [])];
    q.shift();
    const nextNo = now + 1;

    const next = {
      ...state,
      nowServing: { ...state.nowServing, [room]: now },
      upNext: { ...state.upNext, [room]: nextNo },
      queues: { ...state.queues, [room]: q },
      status: { ...state.status, [room]: "CALLING" },
      customCall: { ...state.customCall, [room]: null },
      consultDurations: { ...state.consultDurations, [room]: durations },
      lastServeAt: { ...state.lastServeAt, [room]: nowTime },
    };
    setAndSync(next);
  };

  const prevToken = () => {
    const now = Math.max(1, (state.nowServing[room] || 1) - 1);
    const nextNo = now + 1;
    const next = {
      ...state,
      nowServing: { ...state.nowServing, [room]: now },
      upNext: { ...state.upNext, [room]: nextNo },
      status: { ...state.status, [room]: "CALLING" },
      customCall: { ...state.customCall, [room]: null },
    };
    setAndSync(next);
  };

  const breakResume = () => {
    const cur = state.status[room];
    const nextStatus = cur === "ON BREAK" ? "AVAILABLE" : "ON BREAK";
    const next = { ...state, status: { ...state.status, [room]: nextStatus } };
    setAndSync(next);
  };

  const recall = () => {
    const next = { ...state, status: { ...state.status, [room]: "RECALL" } };
    setAndSync(next);
  };

  const customCall = () => {
    const value = prompt("Custom token to call?");
    if (!value) return;
    const next = {
      ...state,
      customCall: { ...state.customCall, [room]: value },
      status: { ...state.status, [room]: "CALLING" },
    };
    setAndSync(next);
  };

  // Logout & Unassign (removes from Lobby as well)
  const logoutAndUnassign = () => {
    const next = {
      ...state,
      assigned: { ...state.assigned, [room]: null },
      sessions: { ...state.sessions, [room]: null },
      nowServing: { ...state.nowServing, [room]: null },
      upNext: { ...state.upNext, [room]: null },
      queues: { ...state.queues, [room]: [] },
      customCall: { ...state.customCall, [room]: null },
      status: { ...state.status, [room]: "AVAILABLE" },
      consultDurations: { ...state.consultDurations, [room]: [] },
      lastServeAt: { ...state.lastServeAt, [room]: 0 },
    };
    const withTs = ensureSchema({ ...next, _updatedAt: Date.now() });
    saveAndSync(withTs);
    setState(withTs);
    localStorage.removeItem("n1_role");
    localStorage.removeItem("n1_room");
    navigate("/login", { replace: true });
  };

  const assigned = state.assigned[room];
  const sessionActive = !!state.sessions[room];

  return (
    <div className="min-h-screen bg-neutral-50 text-neutral-900 p-6">
      <div className="max-w-3xl mx-auto space-y-4">
        <div className="flex items-center justify-between">
          <img src="/logo.png" alt="N1 Logo" className="h-6" />
          <button className="text-sm underline" onClick={logoutAndUnassign}>Logout & Unassign Room</button>
        </div>

        <div className="rounded border bg-white p-4">
          <div className="font-semibold">Assigned Doctor</div>
          <div>{assigned ? `${assigned.name} (${assigned.department || "General"})` : <span className="opacity-60">No doctor assigned</span>}</div>
        </div>

        <div className="rounded border bg-white p-4 flex flex-wrap gap-2">
          <button className="px-3 py-1 rounded bg-green-600 text-white" onClick={startSession}>Start Session</button>
          <button className="px-3 py-1 rounded bg-red-600 text-white" onClick={endSession}>End Session</button>
          <button disabled={!sessionActive} className={`px-3 py-1 rounded text-white ${sessionActive ? "bg-blue-600" : "bg-blue-600/40 cursor-not-allowed"}`} onClick={nextToken}>Next</button>
          <button disabled={!sessionActive} className={`px-3 py-1 rounded text-white ${sessionActive ? "bg-blue-500" : "bg-blue-500/40 cursor-not-allowed"}`} onClick={prevToken}>Previous</button>
          <button className="px-3 py-1 rounded text-white bg-yellow-600" onClick={breakResume}>{state.status[room] === "ON BREAK" ? "Resume" : "On Break"}</button>
          <button disabled={!sessionActive} className={`px-3 py-1 rounded text-white ${sessionActive ? "bg-indigo-600" : "bg-indigo-600/40 cursor-not-allowed"}`} onClick={recall}>Recall</button>
          <button disabled={!sessionActive} className={`px-3 py-1 rounded text-white ${sessionActive ? "bg-purple-600" : "bg-purple-600/40 cursor-not-allowed"}`} onClick={customCall}>Custom Call</button>
        </div>

        <div className="rounded border bg-white p-4">
          <div>Now Serving: <span className="font-bold">{state.customCall[room] ?? state.nowServing[room] ?? "—"}</span></div>
          <div>Up Next: <span className="font-bold">{state.upNext[room] ?? "—"}</span></div>
          <div>Status: <span className="font-bold">{state.status[room] === "PAUSED" ? "ON BREAK" : state.status[room]}</span></div>
        </div>
      </div>
    </div>
  );
}

/**********************
 * LoginPage (no nav)
 **********************/
function LoginPage() {
  const [state] = useState(loadState());
  const [role, setRole] = useState("DOCTOR");
  const [room, setRoom] = useState("R01");
  const [user, setUser] = useState("");
  const [pass, setPass] = useState("");
  const [error, setError] = useState("");
  const navigate = useNavigate();

  const submit = async (e) => {
    e.preventDefault();
    setError("");

    if (role === "ADMIN") {
      if (user === "admin" && pass === "admin") {
        localStorage.setItem("n1_role", "ADMIN");
        navigate("/admin", { replace: true });
        return;
      }
      setError("Invalid ADMIN credentials");
      return;
    }

    if (role === "DOCTOR") {
      const creds = state.roomCredentials?.[room];
      if (creds && user === creds.username && pass === creds.password) {
        localStorage.setItem("n1_role", "DOCTOR");
        localStorage.setItem("n1_room", room);
        navigate("/doctor", { replace: true });
        return;
      }
      setError("Invalid room credentials");
      return;
    }

    if (role === "SUPERADMIN") {
      if (user === "root" && pass === "root") {
        localStorage.setItem("n1_role", "SUPERADMIN");
        navigate("/superadmin", { replace: true });
        return;
      }
      setError("Invalid SUPERADMIN credentials");
      return;
    }
  };

  return (
    <div className="min-h-screen bg-neutral-50 text-neutral-900 p-6">
      <div className="max-w-md mx-auto">
        <div className="flex items-center justify-center mb-4">
          <img src="/logo.png" alt="N1 Logo" className="h-10" />
        </div>
        <h1 className="text-2xl font-bold mb-4">Login</h1>
        <form onSubmit={submit} className="space-y-3 bg-white border rounded-xl p-4">
          <div>
            <label className="block text-sm font-medium">Role</label>
            <select className="border rounded px-2 py-1 w-full" value={role} onChange={(e) => setRole(e.target.value)}>
              <option>DOCTOR</option>
              <option>ADMIN</option>
              <option>SUPERADMIN</option>
            </select>
          </div>
          {role === "DOCTOR" && (
            <div>
              <label className="block text-sm font-medium">Room</label>
              <select className="border rounded px-2 py-1 w-full" value={room} onChange={(e) => setRoom(e.target.value)}>
                {ROOM_IDS.map((r) => (
                  <option key={r}>{r}</option>
                ))}
              </select>
            </div>
          )}
          <div>
            <label className="block text-sm font-medium">Username</label>
            <input className="border rounded px-2 py-1 w-full" value={user} onChange={(e) => setUser(e.target.value)} placeholder={role === "DOCTOR" ? "room_r01" : role === "ADMIN" ? "admin" : "root"} />
          </div>
          <div>
            <label className="block text-sm font-medium">Password</label>
            <input type="password" className="border rounded px-2 py-1 w-full" value={pass} onChange={(e) => setPass(e.target.value)} placeholder={role === "DOCTOR" ? "room_r01" : role === "ADMIN" ? "admin" : "root"} />
          </div>
          {error && <div className="text-red-600 text-sm">{error}</div>}
          <button type="submit" className="px-3 py-2 bg-blue-600 text-white rounded w-full">Sign in</button>
        </form>
      </div>
    </div>
  );
}

/**********************
 * Minimal TopNav (Logout only) + Guards + Router Shell
 **********************/
function TopNav() {
  const logout = () => {
    localStorage.removeItem("n1_role");
    localStorage.removeItem("n1_room");
    window.location.href = "/N1/login";
  };
  const role = localStorage.getItem("n1_role");
  if (!role) return null;
  return (
    <div className="w-full bg-black text-white px-4 py-2 flex items-center justify-between">
      <img src="/logo.png" alt="N1 Logo" className="h-6" />
      <div className="text-sm">
        <button className="underline" onClick={logout}>Logout</button>
      </div>
    </div>
  );
}

function Guard({ role, children }) {
  const current = localStorage.getItem("n1_role");
  const room = localStorage.getItem("n1_room");
  if (!role) return children;
  if (role === "DOCTOR") return current === "DOCTOR" && room ? children : <Navigate to="/login" replace />;
  return current === role ? children : <Navigate to="/login" replace />;
}

function Shell() {
  const location = useLocation();
  const path = location.pathname;
  const hideNav = path === "/lobby" || path === "/login" || path === "/doctor";
  return (
    <>
      {!hideNav && <TopNav />}
      <Routes>
        <Route path="/lobby" element={<Lobby />} />
        <Route path="/superadmin" element={<Guard role="SUPERADMIN"><SuperAdminPortal /></Guard>} />
        <Route path="/admin" element={<Guard role="ADMIN"><AdminPortal /></Guard>} />
        <Route path="/doctor" element={<Guard role="DOCTOR"><DoctorPortal /></Guard>} />
        <Route path="/login" element={<LoginPage />} />
        <Route path="/" element={<Navigate to="/lobby" replace />} />
      </Routes>
    </>
  );
}

export default function N1App() {
  return (
    <Router basename="/N1">
      <Shell />
    </Router>
  );
}
