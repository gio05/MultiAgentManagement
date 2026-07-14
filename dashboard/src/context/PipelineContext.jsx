import { createContext, useContext, useReducer, useCallback, useEffect, useRef } from "react";
import { api } from "../lib/api";
import { useSocket } from "../hooks/useSocket";

// ─── Initial State ──────────────────────────────────────────────────────────

const initialState = {
  // Data
  tasks: [],
  agents: [],
  mcp: [],
  mcpPresets: [],
  mcpCredentials: [],
  state: null,
  progress: null,
  plan: null,
  pipeline: null,
  todoLog: [],
  logs: [],
  hasPlan: false,
  hasState: false,

  // Input files
  inputFiles: [],
  inputsValid: false,

  // Pipeline process
  pipelineRunning: false,
  pipelinePid: null,
  pipelineExit: null, // { code, message, timestamp } — set on pipeline:exit

  // Heartbeat / health
  heartbeat: null, // latest heartbeat from server { serverTime, uptime, pipeline: {...}, wsClients }
  lastHeartbeat: null, // timestamp of last heartbeat received
  planApproval: null, // { approval, isPendingApproval } — from plan-approval WS events

  // Project context
  currentProject: null, // { displayName, planName, projectTitle, isEmpty, ... } from GET /api/project/current
  archives: [], // list of archived projects from GET /api/project/archives

  // Interrupts
  interrupts: [], // list of interrupt messages from GET /api/interrupts
  activeInterrupt: null, // currently processing interrupt (from WS events)

  // Messages (smart router)
  messages: [], // list of all messages from GET /api/messages
  activeMessage: null, // currently processing message (from WS events)

  // Project mode (orchestrated | cron)
  projectMode: "orchestrated", // from runtime/PROJECT_MODE.json

  // Cron pipeline state
  cronRunning: false,
  cronPaused: false,
  cronState: null, // current cron run state from STATE.json
  cronDefinition: null, // pipeline definition from PIPELINE_DEF.yml
  cronHistory: [], // cron run history from HISTORY.json

  // Cron execution log — live AI session messages streamed during callLLM()
  cronExecLog: [], // { kind, stepTitle, timestamp, content?, toolName?, detail?, state?, result? }
  cronExecActive: false, // true while an LLM call is in progress

  // Connection
  connected: false,
  loading: true,
  error: null,

  // UI
  view: "dashboard", // dashboard | input | pipeline | kanban | agents | mcp | logs | settings | messages
};

// ─── Reducer ────────────────────────────────────────────────────────────────

function reducer(state, action) {
  switch (action.type) {
    case "HYDRATE":
      return {
        ...state,
        ...action.payload,
        // Ensure cron fields from server hydration are mapped
        projectMode: action.payload.projectMode || state.projectMode,
        cronRunning: action.payload.cronRunning ?? state.cronRunning,
        cronPaused: action.payload.cronPaused ?? state.cronPaused,
        cronState: action.payload.cronState ?? state.cronState,
        cronDefinition: action.payload.cronDefinition ?? state.cronDefinition,
        loading: false,
        error: null,
      };
    case "REFRESH":
      return {
        ...state,
        tasks: action.payload.tasks ?? state.tasks,
        state: action.payload.state ?? state.state,
        progress: action.payload.progress ?? state.progress,
        plan: action.payload.plan ?? state.plan,
        pipeline: action.payload.pipeline ?? state.pipeline,
        todoLog: action.payload.todoLog ?? state.todoLog,
        hasPlan: action.payload.hasPlan ?? state.hasPlan,
        hasState: action.payload.hasState ?? state.hasState,
        inputFiles: action.payload.inputFiles ?? state.inputFiles,
        inputsValid: action.payload.inputsValid ?? state.inputsValid,
        // Cron fields (updated by inline cron executor via refresh broadcasts)
        cronState: action.payload.cronState ?? state.cronState,
        cronRunning: action.payload.cronRunning ?? state.cronRunning,
        cronPaused: action.payload.cronPaused ?? state.cronPaused,
        cronDefinition: action.payload.cronDefinition ?? state.cronDefinition,
        projectMode: action.payload.projectMode ?? state.projectMode,
        // MCP data (updated when credentials/config change)
        mcp: action.payload.mcp ?? state.mcp,
      };
    case "SET_CONNECTED":
      return { ...state, connected: action.payload };
    case "SET_VIEW":
      return { ...state, view: action.payload };
    case "SET_PIPELINE_RUNNING":
      return {
        ...state,
        pipelineRunning: action.payload.running,
        pipelinePid: action.payload.pid ?? state.pipelinePid,
        pipelineExit: action.payload.running ? null : state.pipelineExit,
      };
    case "ADD_LOG":
      return {
        ...state,
        logs: [...state.logs, action.payload].slice(-500),
      };
    case "PIPELINE_EXIT":
      return {
        ...state,
        pipelineRunning: false,
        pipelinePid: null,
        pipelineExit: {
          code: action.payload?.code ?? null,
          message: action.payload?.message ?? null,
          timestamp: Date.now(),
        },
      };
    case "DISMISS_EXIT":
      return {
        ...state,
        pipelineExit: null,
      };
    case "HEARTBEAT":
      return {
        ...state,
        heartbeat: action.payload,
        lastHeartbeat: Date.now(),
        // Sync pipelineRunning from heartbeat if server says it's running but we don't know
        pipelineRunning: action.payload?.pipeline?.running ?? state.pipelineRunning,
        // Sync cron state from heartbeat
        projectMode: action.payload?.projectMode || state.projectMode,
        cronRunning: action.payload?.cron?.running ?? state.cronRunning,
        cronPaused: action.payload?.cron?.paused ?? state.cronPaused,
      };
    case "SET_LOADING":
      return { ...state, loading: action.payload };
    case "SET_ERROR":
      return { ...state, error: action.payload, loading: false };
    case "PLAN_APPROVAL":
      return { ...state, planApproval: action.payload };
    case "SET_CURRENT_PROJECT":
      return { ...state, currentProject: action.payload };
    case "SET_ARCHIVES":
      return { ...state, archives: action.payload };
    case "SET_INTERRUPTS":
      return { ...state, interrupts: action.payload };
    case "ADD_INTERRUPT":
      return {
        ...state,
        interrupts: [...state.interrupts, action.payload],
        activeInterrupt: action.payload,
      };
    case "UPDATE_INTERRUPT": {
      const updated = state.interrupts.map((i) =>
        i.id === action.payload.id ? { ...i, ...action.payload } : i
      );
      return {
        ...state,
        interrupts: updated,
        activeInterrupt: action.payload.status === "completed" || action.payload.status === "failed"
          ? null
          : action.payload,
      };
    }
    case "SET_MESSAGES":
      return { ...state, messages: action.payload };
    case "ADD_MESSAGE":
      return {
        ...state,
        messages: [...state.messages, action.payload],
        activeMessage: action.payload,
      };
    case "UPDATE_MESSAGE": {
      const updatedMsgs = state.messages.map((m) =>
        m.id === action.payload.id ? { ...m, ...action.payload } : m
      );
      return {
        ...state,
        messages: updatedMsgs,
        activeMessage: action.payload.status === "completed" || action.payload.status === "failed"
          ? null
          : action.payload,
      };
    }
    // ── Cron ──
    case "SET_PROJECT_MODE":
      return { ...state, projectMode: action.payload || "orchestrated" };
    case "SET_CRON_RUNNING":
      return {
        ...state,
        cronRunning: action.payload.running,
      };
    case "SET_CRON_STATE":
      return { ...state, cronState: action.payload };
    case "SET_CRON_DEFINITION":
      return { ...state, cronDefinition: action.payload };
    case "SET_CRON_HISTORY":
      return { ...state, cronHistory: action.payload };
    case "SET_CRON_PAUSED":
      return { ...state, cronPaused: action.payload };
    case "CRON_EXIT":
      return {
        ...state,
        cronRunning: false,
        cronExecActive: false,
        pipelineExit: {
          code: action.payload?.code ?? null,
          message: action.payload?.message ?? null,
          timestamp: Date.now(),
        },
      };
    // ── Cron LLM execution log ──
    case "CRON_LLM_START":
      return {
        ...state,
        cronExecActive: true,
        cronExecLog: [
          ...state.cronExecLog,
          { kind: "system", content: `Starting: ${action.payload.stepTitle}`, timestamp: action.payload.timestamp },
        ].slice(-500),
      };
    case "CRON_LLM_MESSAGE":
      return {
        ...state,
        cronExecLog: [...state.cronExecLog, action.payload].slice(-500),
      };
    case "CRON_LLM_UPDATE":
      // Replace an existing tool entry in-place by matching callID
      return {
        ...state,
        cronExecLog: state.cronExecLog.map((e) =>
          e.callID && e.callID === action.payload.callID ? { ...action.payload } : e
        ),
      };
    case "CRON_LLM_END":
      return {
        ...state,
        cronExecActive: false,
        cronExecLog: [
          ...state.cronExecLog,
          {
            kind: "system",
            content: action.payload.status === "completed"
              ? `Completed: ${action.payload.stepTitle} (${action.payload.totalSec}s)`
              : `Failed: ${action.payload.stepTitle} — ${action.payload.error || "unknown error"}`,
            timestamp: action.payload.timestamp,
          },
        ].slice(-500),
      };
    case "CLEAR_CRON_EXEC_LOG":
      return { ...state, cronExecLog: [], cronExecActive: false };
    // ── MCP Management ──
    case "SET_MCP":
      return { ...state, mcp: action.payload };
    case "SET_MCP_PRESETS":
      return { ...state, mcpPresets: action.payload };
    case "SET_MCP_CREDENTIALS":
      return { ...state, mcpCredentials: action.payload };
    default:
      return state;
  }
}

// ─── Context ────────────────────────────────────────────────────────────────

const PipelineContext = createContext(null);

export function PipelineProvider({ children }) {
  const [state, dispatch] = useReducer(reducer, initialState);

  // Ref for cron history fetch — allows WS handler to trigger it without stale closure
  const cronHistoryFetchRef = useRef(null);

  // Handle WebSocket messages
  const handleWsMessage = useCallback((msg) => {
    switch (msg.event) {
      case "connected":
        dispatch({ type: "HYDRATE", payload: msg.data });
        break;
      case "refresh":
        dispatch({ type: "REFRESH", payload: msg.data });
        break;
      case "log":
        dispatch({ type: "ADD_LOG", payload: msg.data });
        break;
      case "pipeline:start":
        dispatch({
          type: "SET_PIPELINE_RUNNING",
          payload: { running: true, pid: msg.data.pid },
        });
        // If this is a cron-inline start, also set cronRunning
        if (msg.data.mode === "cron-inline") {
          dispatch({ type: "SET_CRON_RUNNING", payload: { running: true } });
        }
        break;
      case "pipeline:exit":
        dispatch({ type: "PIPELINE_EXIT", payload: msg.data });
        break;
      case "heartbeat":
        dispatch({ type: "HEARTBEAT", payload: msg.data });
        break;
      case "plan-approval":
        dispatch({ type: "PLAN_APPROVAL", payload: msg.data });
        break;
      case "interrupt:received":
        dispatch({ type: "ADD_INTERRUPT", payload: msg.data });
        break;
      case "interrupt:injected":
      case "interrupt:replanning":
      case "interrupt:completed":
      case "interrupt:failed":
        dispatch({ type: "UPDATE_INTERRUPT", payload: msg.data });
        break;
      case "message:received":
        dispatch({ type: "ADD_MESSAGE", payload: msg.data });
        break;
      case "message:classified":
      case "message:answered":
        dispatch({ type: "UPDATE_MESSAGE", payload: msg.data });
        break;
      // ── Cron events ──
      case "cron:start":
        dispatch({ type: "SET_CRON_RUNNING", payload: { running: true } });
        break;
      case "cron:exit":
        dispatch({ type: "CRON_EXIT", payload: msg.data });
        break;
      case "cron:paused":
        dispatch({ type: "SET_CRON_PAUSED", payload: true });
        break;
      case "cron:resumed":
        dispatch({ type: "SET_CRON_PAUSED", payload: false });
        dispatch({ type: "SET_CRON_RUNNING", payload: { running: true } });
        break;
      // Cron run lifecycle — the server also sends "refresh" events with
      // full state for each of these, so step progress is already handled
      // by the "refresh" case above.  We only need the run:end to refetch
      // history since it's a separate list from cronState.
      case "cron:run:start":
        dispatch({ type: "SET_CRON_RUNNING", payload: { running: true } });
        break;
      case "cron:run:end":
        // Trigger a history refresh so Recent Runs and CronRunsView update
        if (cronHistoryFetchRef.current) cronHistoryFetchRef.current();
        break;
      case "cron:step:start":
      case "cron:step:end":
        // Handled by the "refresh" broadcast that accompanies each of these
        break;
      case "cron:next":
        // Schedule info — the refresh event will update cronState.nextRunAt
        break;
      // ── Cron LLM execution log ──
      case "cron:llm:start":
        dispatch({ type: "CRON_LLM_START", payload: msg.data });
        break;
      case "cron:llm:message":
        dispatch({ type: "CRON_LLM_MESSAGE", payload: msg.data });
        break;
      case "cron:llm:update":
        dispatch({ type: "CRON_LLM_UPDATE", payload: msg.data });
        break;
      case "cron:llm:end":
        dispatch({ type: "CRON_LLM_END", payload: msg.data });
        break;
      default:
        break;
    }
  }, []);

  const { connected, reconnect, lastHeartbeat: wsLastHeartbeat } = useSocket(handleWsMessage);

  // Sync connection status
  useEffect(() => {
    dispatch({ type: "SET_CONNECTED", payload: connected });
  }, [connected]);

  // Fallback: if WS doesn't hydrate in 3s, use REST API
  useEffect(() => {
    const timer = setTimeout(async () => {
      if (state.loading) {
        try {
          const data = await api.dashboard();
          dispatch({ type: "HYDRATE", payload: data });
        } catch (err) {
          dispatch({ type: "SET_ERROR", payload: err.message });
        }
      }
    }, 3000);
    return () => clearTimeout(timer);
  }, [state.loading]);

  // Fetch current project info + archive list + interrupts on mount and after hydration
  useEffect(() => {
    if (!state.loading) {
      api.currentProject()
        .then((data) => dispatch({ type: "SET_CURRENT_PROJECT", payload: data }))
        .catch(() => {});
      api.listArchives()
        .then((data) => dispatch({ type: "SET_ARCHIVES", payload: data.archives || [] }))
        .catch(() => {});
      api.getInterrupts()
        .then((data) => dispatch({ type: "SET_INTERRUPTS", payload: data.interrupts || [] }))
        .catch(() => {});
      api.getMessages()
        .then((data) => dispatch({ type: "SET_MESSAGES", payload: data.messages || [] }))
        .catch(() => {});
      // Fetch cron data if in cron mode
      api.getProjectMode()
        .then((data) => {
          const mode = data.mode || "orchestrated";
          dispatch({ type: "SET_PROJECT_MODE", payload: mode });
          if (mode === "cron") {
            api.cronStatus()
              .then((cs) => {
                dispatch({ type: "SET_CRON_STATE", payload: cs.currentRun || cs.state || null });
                dispatch({ type: "SET_CRON_PAUSED", payload: cs.paused === true });
                dispatch({ type: "SET_CRON_RUNNING", payload: { running: cs.running === true } });
              })
              .catch(() => {});
            api.cronDefinition()
              .then((cd) => dispatch({ type: "SET_CRON_DEFINITION", payload: cd.definition || null }))
              .catch(() => {});
            api.cronHistory()
              .then((ch) => dispatch({ type: "SET_CRON_HISTORY", payload: ch.runs || ch.history || [] }))
              .catch(() => {});
          }
        })
        .catch(() => {});
    }
  }, [state.loading]);

  // ─── Actions ────────────────────────────────────────────────────────────

  const setView = useCallback((view) => {
    dispatch({ type: "SET_VIEW", payload: view });
  }, []);

  const startPipeline = useCallback(async (options = {}) => {
    try {
      const result = await api.startPipeline(options);
      if (result.success) {
        dispatch({
          type: "SET_PIPELINE_RUNNING",
          payload: { running: true, pid: result.pid },
        });
      }
      return result;
    } catch (err) {
      return { success: false, error: err.message };
    }
  }, []);

  const fetchInputStatus = useCallback(async () => {
    try {
      const data = await api.getInputs();
      dispatch({
        type: "REFRESH",
        payload: {
          inputFiles: data.files,
          inputsValid: data.valid,
        },
      });
      return data;
    } catch {
      return null;
    }
  }, []);

  const stopPipeline = useCallback(async () => {
    try {
      return await api.stopPipeline();
    } catch (err) {
      return { success: false, error: err.message };
    }
  }, []);

  const pausePipeline = useCallback(async () => {
    try {
      return await api.pausePipeline();
    } catch (err) {
      return { success: false, error: err.message };
    }
  }, []);

  const resumePipeline = useCallback(async (options = {}) => {
    try {
      const result = await api.resumePipeline(options);
      if (result.success) {
        dispatch({
          type: "SET_PIPELINE_RUNNING",
          payload: { running: true, pid: result.pid },
        });
      }
      return result;
    } catch (err) {
      return { success: false, error: err.message };
    }
  }, []);

  const submitInput = useCallback(async (message, actions) => {
    try {
      return await api.submitInput(message, actions);
    } catch (err) {
      return { success: false, error: err.message };
    }
  }, []);

  const refreshData = useCallback(async () => {
    try {
      const data = await api.dashboard();
      dispatch({ type: "HYDRATE", payload: data });
    } catch (err) {
      dispatch({ type: "SET_ERROR", payload: err.message });
    }
  }, []);

  const dismissExit = useCallback(() => {
    dispatch({ type: "DISMISS_EXIT" });
  }, []);

  const archiveProject = useCallback(async (name, options = {}) => {
    try {
      const result = await api.archiveProject(name, options);
      if (result.success) {
        // After archiving, refresh dashboard + project info
        await refreshData();
        await fetchCurrentProject();
        await fetchArchives();
      }
      return result;
    } catch (err) {
      return { success: false, error: err.message };
    }
  }, [refreshData]);

  const fetchCurrentProject = useCallback(async () => {
    try {
      const data = await api.currentProject();
      dispatch({ type: "SET_CURRENT_PROJECT", payload: data });
      return data;
    } catch {
      return null;
    }
  }, []);

  const fetchArchives = useCallback(async () => {
    try {
      const data = await api.listArchives();
      dispatch({ type: "SET_ARCHIVES", payload: data.archives || [] });
      return data.archives || [];
    } catch {
      return [];
    }
  }, []);

  const restoreProject = useCallback(async (archiveName) => {
    try {
      const result = await api.restoreProject(archiveName);
      if (result.success) {
        // After restoring, refresh everything
        await refreshData();
        await fetchCurrentProject();
        await fetchArchives();
      }
      return result;
    } catch (err) {
      return { success: false, error: err.message };
    }
  }, [refreshData]);

  const deleteArchive = useCallback(async (name) => {
    try {
      const result = await api.deleteArchive(name);
      if (result.success) {
        await fetchArchives();
      }
      return result;
    } catch (err) {
      return { success: false, error: err.message };
    }
  }, []);

  const saveProject = useCallback(async (archiveName) => {
    try {
      const result = await api.saveToArchive(archiveName);
      if (result.success) {
        await fetchCurrentProject();
        await fetchArchives();
      }
      return result;
    } catch (err) {
      return { success: false, error: err.message };
    }
  }, []);

  const newProject = useCallback(async (options = {}) => {
    try {
      const result = await api.newProject(options);
      if (result.success) {
        // Optimistically set empty-project state BEFORE navigating to setup.
        // This prevents the race condition where refreshData/fetchCurrentProject
        // haven't resolved yet and SetupFormWithModeSelector sees stale
        // currentProject.isEmpty === false, skipping the mode selector.
        dispatch({
          type: "SET_CURRENT_PROJECT",
          payload: {
            isEmpty: true,
            hasGoal: false,
            hasPlan: false,
            displayName: options.title || null,
          },
        });
        dispatch({ type: "SET_PROJECT_MODE", payload: "orchestrated" });
        // Navigate to setup so the user sees the mode selector immediately
        dispatch({ type: "SET_VIEW", payload: "setup" });
        // Then refresh in background to get accurate server state
        await refreshData();
        await fetchCurrentProject();
        await fetchArchives();
      }
      return result;
    } catch (err) {
      return { success: false, error: err.message };
    }
  }, [refreshData]);

  const setProjectTitle = useCallback(async (title) => {
    try {
      const result = await api.setProjectTitle(title);
      if (result.success) {
        await fetchCurrentProject();
      }
      return result;
    } catch (err) {
      return { success: false, error: err.message };
    }
  }, []);

  // ─── Interrupt Actions ──────────────────────────────────────────────────

  const sendInterrupt = useCallback(async ({ message, priority, author, autoResume }) => {
    try {
      const result = await api.sendInterrupt({ message, priority, author, autoResume });
      return result;
    } catch (err) {
      return { success: false, error: err.message };
    }
  }, []);

  const fetchInterrupts = useCallback(async () => {
    try {
      const data = await api.getInterrupts();
      dispatch({ type: "SET_INTERRUPTS", payload: data.interrupts || [] });
      return data.interrupts || [];
    } catch {
      return [];
    }
  }, []);

  const clearInterrupts = useCallback(async () => {
    try {
      const result = await api.clearInterrupts();
      if (result.success) {
        dispatch({ type: "SET_INTERRUPTS", payload: [] });
      }
      return result;
    } catch (err) {
      return { success: false, error: err.message };
    }
  }, []);

  // ─── Message Actions (Smart Router) ─────────────────────────────────────

  const sendMessage = useCallback(async ({ message, author, priority, autoResume, forceIntent }) => {
    try {
      const result = await api.sendMessage({ message, author, priority, autoResume, forceIntent });
      return result;
    } catch (err) {
      return { success: false, error: err.message };
    }
  }, []);

  const fetchMessages = useCallback(async () => {
    try {
      const data = await api.getMessages();
      dispatch({ type: "SET_MESSAGES", payload: data.messages || [] });
      return data.messages || [];
    } catch {
      return [];
    }
  }, []);

  const clearMessages = useCallback(async () => {
    try {
      const result = await api.clearMessages();
      if (result.success) {
        dispatch({ type: "SET_MESSAGES", payload: [] });
      }
      return result;
    } catch (err) {
      return { success: false, error: err.message };
    }
  }, []);

  // ─── Cron Actions ───────────────────────────────────────────────────────

  const startCronPipeline = useCallback(async (options = {}) => {
    try {
      // Always reset run count when user explicitly starts — they want it to run
      const result = await api.cronStart({ resetRunCount: true, ...options });
      if (result.success) {
        dispatch({ type: "SET_CRON_RUNNING", payload: { running: true } });
      }
      return result;
    } catch (err) {
      return { success: false, error: err.message };
    }
  }, []);

  const stopCronPipeline = useCallback(async () => {
    try {
      return await api.cronStop();
    } catch (err) {
      return { success: false, error: err.message };
    }
  }, []);

  const pauseCronPipeline = useCallback(async () => {
    try {
      const result = await api.cronPause();
      if (result.success) {
        dispatch({ type: "SET_CRON_PAUSED", payload: true });
      }
      return result;
    } catch (err) {
      return { success: false, error: err.message };
    }
  }, []);

  const resumeCronPipeline = useCallback(async () => {
    try {
      const result = await api.cronResume();
      if (result.success) {
        dispatch({ type: "SET_CRON_PAUSED", payload: false });
        dispatch({ type: "SET_CRON_RUNNING", payload: { running: true } });
      }
      return result;
    } catch (err) {
      return { success: false, error: err.message };
    }
  }, []);

  const forceRunCronPipeline = useCallback(async () => {
    try {
      const result = await api.cronForceRun();
      if (result.success) {
        // Force-run may start the scheduler if it wasn't running
        dispatch({ type: "SET_CRON_RUNNING", payload: { running: true } });
        dispatch({ type: "SET_CRON_PAUSED", payload: false });
      }
      return result;
    } catch (err) {
      return { success: false, error: err.message };
    }
  }, []);

  const fetchCronStatus = useCallback(async () => {
    try {
      const data = await api.cronStatus();
      dispatch({ type: "SET_CRON_STATE", payload: data.currentRun || data.state || null });
      dispatch({ type: "SET_CRON_PAUSED", payload: data.paused === true });
      dispatch({ type: "SET_CRON_RUNNING", payload: { running: data.running === true } });
      return data;
    } catch {
      return null;
    }
  }, []);

  const fetchCronHistory = useCallback(async () => {
    try {
      const data = await api.cronHistory();
      dispatch({ type: "SET_CRON_HISTORY", payload: data.runs || data.history || [] });
      return data.runs || data.history || [];
    } catch {
      return [];
    }
  }, []);

  // Keep the ref in sync so the WS handler can call it without stale closures
  cronHistoryFetchRef.current = fetchCronHistory;

  const fetchCronDefinition = useCallback(async () => {
    try {
      const data = await api.cronDefinition();
      dispatch({ type: "SET_CRON_DEFINITION", payload: data.definition || null });
      return data.definition || null;
    } catch {
      return null;
    }
  }, []);

  const setupCronPipeline = useCallback(async (payload) => {
    try {
      const result = await api.cronSetup(payload);
      if (result.success) {
        dispatch({ type: "SET_PROJECT_MODE", payload: "cron" });
        await refreshData();
        await fetchCurrentProject();
        if (result.definition) {
          dispatch({ type: "SET_CRON_DEFINITION", payload: result.definition });
        }
      }
      return result;
    } catch (err) {
      return { success: false, error: err.message };
    }
  }, [refreshData]);

  const clearCronExecLog = useCallback(() => {
    dispatch({ type: "CLEAR_CRON_EXEC_LOG" });
  }, []);

  const retryCronRun = useCallback(async (runId) => {
    try {
      const result = await api.cronRetryRun(runId);
      if (result.success) {
        dispatch({ type: "SET_CRON_RUNNING", payload: { running: true } });
        // Refresh history after a short delay to pick up the new retry run
        setTimeout(() => fetchCronHistory(), 1000);
      }
      return result;
    } catch (err) {
      return { success: false, error: err.message };
    }
  }, [fetchCronHistory]);

  const saveCronDefinition = useCallback(async (yaml) => {
    try {
      const result = await api.cronSaveDefinition(yaml);
      if (result.success && result.definition) {
        dispatch({ type: "SET_CRON_DEFINITION", payload: result.definition });
      }
      return result;
    } catch (err) {
      return { success: false, error: err.message };
    }
  }, []);

  const updateCronSchedule = useCallback(async ({ cron, max_runs }) => {
    try {
      const result = await api.cronUpdateSchedule({ cron, max_runs });
      if (result.success && result.definition) {
        dispatch({ type: "SET_CRON_DEFINITION", payload: result.definition });
      }
      return result;
    } catch (err) {
      return { success: false, error: err.message };
    }
  }, []);

  const replanCronPipeline = useCallback(async (description) => {
    try {
      const result = await api.cronReplan(description);
      if (result.success && result.definition) {
        dispatch({ type: "SET_CRON_DEFINITION", payload: result.definition });
      }
      return result;
    } catch (err) {
      return { success: false, error: err.message };
    }
  }, []);

  // ─── MCP Management Actions ─────────────────────────────────────────────

  const fetchMcpServers = useCallback(async () => {
    try {
      const data = await api.mcp();
      dispatch({ type: "SET_MCP", payload: data });
      return data;
    } catch {
      return [];
    }
  }, []);

  const fetchMcpPresets = useCallback(async () => {
    try {
      const data = await api.mcpPresets();
      dispatch({ type: "SET_MCP_PRESETS", payload: data.presets || [] });
      return data.presets || [];
    } catch {
      return [];
    }
  }, []);

  const fetchMcpCredentials = useCallback(async () => {
    try {
      const data = await api.mcpCredentials();
      dispatch({ type: "SET_MCP_CREDENTIALS", payload: data.credentials || [] });
      return data.credentials || [];
    } catch {
      return [];
    }
  }, []);

  const setMcpCredentials = useCallback(async (credentials) => {
    try {
      const result = await api.mcpSetCredentials(credentials);
      if (result.success) {
        // Refresh both credentials and servers (configured status may change)
        await fetchMcpCredentials();
        await fetchMcpServers();
      }
      return result;
    } catch (err) {
      return { success: false, error: err.message };
    }
  }, []);

  const deleteMcpCredential = useCallback(async (key) => {
    try {
      const result = await api.mcpDeleteCredential(key);
      if (result.success) {
        await fetchMcpCredentials();
        await fetchMcpServers();
      }
      return result;
    } catch (err) {
      return { success: false, error: err.message };
    }
  }, []);

  const setMcpProjectConfig = useCallback(async (servers) => {
    try {
      const result = await api.mcpSetProjectConfig(servers);
      if (result.success) {
        await fetchMcpServers();
      }
      return result;
    } catch (err) {
      return { success: false, error: err.message };
    }
  }, []);

  const activateMcpPreset = useCallback(async (presetId) => {
    try {
      const result = await api.mcpActivatePreset(presetId);
      if (result.success) {
        await fetchMcpServers();
        await fetchMcpPresets();
      }
      return result;
    } catch (err) {
      return { success: false, error: err.message };
    }
  }, []);

  const value = {
    ...state,
    // Actions
    setView,
    startPipeline,
    stopPipeline,
    pausePipeline,
    resumePipeline,
    submitInput,
    refreshData,
    fetchInputStatus,
    dismissExit,
    archiveProject,
    saveProject,
    newProject,
    restoreProject,
    setProjectTitle,
    fetchCurrentProject,
    fetchArchives,
    deleteArchive,
    reconnect,
    wsLastHeartbeat,
    // Interrupt actions
    sendInterrupt,
    fetchInterrupts,
    clearInterrupts,
    // Message actions (smart router)
    sendMessage,
    fetchMessages,
    clearMessages,
    // Cron actions
    startCronPipeline,
    stopCronPipeline,
    pauseCronPipeline,
    resumeCronPipeline,
    forceRunCronPipeline,
    fetchCronStatus,
    fetchCronHistory,
    fetchCronDefinition,
    setupCronPipeline,
    clearCronExecLog,
    retryCronRun,
    saveCronDefinition,
    updateCronSchedule,
    replanCronPipeline,
    // MCP management actions
    fetchMcpServers,
    fetchMcpPresets,
    fetchMcpCredentials,
    setMcpCredentials,
    deleteMcpCredential,
    setMcpProjectConfig,
    activateMcpPreset,
  };

  return (
    <PipelineContext.Provider value={value}>
      {children}
    </PipelineContext.Provider>
  );
}

export function usePipeline() {
  const ctx = useContext(PipelineContext);
  if (!ctx) throw new Error("usePipeline must be used inside PipelineProvider");
  return ctx;
}
