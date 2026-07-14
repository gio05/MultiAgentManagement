import { useEffect, useRef, useState, useCallback } from "react";
import { getStoredToken } from "../lib/api";

// Derive WebSocket URL from the current page location so it works on any host
// (localhost, VPS IP, domain, behind reverse proxy, etc.).
// Uses wss:// when the page is served over HTTPS, ws:// otherwise.
function getWsBase() {
  if (typeof window === "undefined") return "ws://localhost:3001/ws";
  const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
  return `${proto}//${window.location.host}/ws`;
}

const RECONNECT_DELAYS = [1000, 2000, 4000, 8000, 16000]; // exponential backoff

/**
 * WebSocket connection hook with auto-reconnect and token auth.
 *
 * Resilient to React 18 Strict Mode double-invocation: uses a module-level
 * singleton so the same physical WebSocket survives the mount→unmount→mount
 * cycle that StrictMode triggers in development.
 *
 * @param {function} onMessage — called with parsed message data on every WS event
 * @returns {{ connected: boolean, send: function, reconnect: function, lastHeartbeat: number|null }}
 */

// ─── Module-level singleton ─────────────────────────────────────────────────
// Shared across all renders / StrictMode remounts so we never double-connect.
let sharedWs = null;
let sharedConnected = false;
let sharedRetries = 0;
let sharedReconnectTimer = null;
let sharedListeners = new Set(); // Set<(msg) => void>

function notifyListeners(msg) {
  for (const fn of sharedListeners) {
    try {
      fn(msg);
    } catch {
      /* ignore listener errors */
    }
  }
}

/** Build the WS URL with token query parameter if auth is enabled */
function buildWsUrl() {
  const base = getWsBase();
  const token = getStoredToken();
  if (token) {
    return `${base}?token=${encodeURIComponent(token)}`;
  }
  return base;
}

function sharedConnect() {
  // Close existing if present
  if (sharedWs) {
    sharedWs.onopen = null;
    sharedWs.onclose = null;
    sharedWs.onerror = null;
    sharedWs.onmessage = null;
    if (sharedWs.readyState < 2) sharedWs.close();
    sharedWs = null;
  }

  try {
    const ws = new WebSocket(buildWsUrl());
    sharedWs = ws;

    ws.onopen = () => {
      sharedConnected = true;
      sharedRetries = 0;
      // Notify all mounted hooks about connection state change
      notifyListeners({ __internal: "connected" });
    };

    ws.onmessage = (ev) => {
      try {
        const msg = JSON.parse(ev.data);
        notifyListeners(msg);
      } catch {
        /* ignore malformed messages */
      }
    };

    ws.onclose = (ev) => {
      sharedConnected = false;
      sharedWs = null;
      notifyListeners({ __internal: "disconnected" });

      // If the server rejected us with 4001 (unauthorized), don't reconnect
      if (ev.code === 4001) {
        notifyListeners({ __internal: "auth_failed" });
        return;
      }

      sharedScheduleReconnect();
    };

    ws.onerror = () => {
      // onclose fires after this — that triggers reconnect
    };
  } catch {
    sharedConnected = false;
    sharedScheduleReconnect();
  }
}

function sharedScheduleReconnect() {
  clearTimeout(sharedReconnectTimer);
  // Only reconnect if there are active listeners (mounted components)
  if (sharedListeners.size === 0) return;
  const idx = Math.min(sharedRetries, RECONNECT_DELAYS.length - 1);
  const delay = RECONNECT_DELAYS[idx];
  sharedRetries += 1;
  sharedReconnectTimer = setTimeout(() => sharedConnect(), delay);
}

// ─── React hook ─────────────────────────────────────────────────────────────

export function useSocket(onMessage) {
  const [connected, setConnected] = useState(sharedConnected);
  const [lastHeartbeat, setLastHeartbeat] = useState(null);
  const onMessageRef = useRef(onMessage);

  // Keep ref in sync
  useEffect(() => {
    onMessageRef.current = onMessage;
  }, [onMessage]);

  useEffect(() => {
    // Listener bridges the shared WS to this component instance
    const listener = (msg) => {
      if (msg?.__internal === "connected") {
        setConnected(true);
        return;
      }
      if (msg?.__internal === "disconnected") {
        setConnected(false);
        return;
      }
      if (msg?.__internal === "auth_failed") {
        // Token was rejected by the server — trigger the auth gate
        window.dispatchEvent(new CustomEvent("auth:unauthorized"));
        return;
      }
      // Track heartbeats
      if (msg?.event === "heartbeat") {
        setLastHeartbeat(Date.now());
      }
      onMessageRef.current?.(msg);
    };

    sharedListeners.add(listener);

    // If no shared connection exists yet, start one
    if (!sharedWs || sharedWs.readyState > 1) {
      sharedConnect();
    } else {
      // Sync current state
      setConnected(sharedConnected);
    }

    return () => {
      sharedListeners.delete(listener);
      // If last listener unmounts, disconnect (prevents leaks in tests/HMR)
      if (sharedListeners.size === 0) {
        clearTimeout(sharedReconnectTimer);
        if (sharedWs) {
          sharedWs.onclose = null;
          if (sharedWs.readyState < 2) sharedWs.close();
          sharedWs = null;
          sharedConnected = false;
        }
      }
    };
  }, []);

  const send = useCallback((data) => {
    if (sharedWs?.readyState === 1) {
      sharedWs.send(JSON.stringify(data));
    }
  }, []);

  const reconnect = useCallback(() => {
    sharedRetries = 0;
    sharedConnect();
  }, []);

  return { connected, send, reconnect, lastHeartbeat };
}
