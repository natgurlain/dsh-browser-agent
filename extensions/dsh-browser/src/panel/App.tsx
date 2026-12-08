/**
 * Side panel application: chat with the local dsh agent, plus a settings
 * view. Renders conversation from session history and live session events;
 * browser actions are driven by the model through the bridge tools (the panel
 * only shows tool activity cards).
 *
 * @module
 */

import { memo, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { BRIDGE_AUDIT_EXPORT_METHOD, BRIDGE_SESSION_PURGE_METHOD, DEFAULT_SNAPSHOT_MAX_CHARS } from '@natgurlain/dsh-browser-agent/src/protocol.ts'
import type { BridgeCaps } from '@natgurlain/dsh-browser-agent/src/protocol.ts'
import type { ServerFrame } from '@natgurlain/dsh-browser-agent/src/protocol.ts'
import { isExternalSessionId } from '@natgurlain/dsh-browser-agent/src/protocol.ts'
import type { BridgeFailure, BridgeState } from '../background/bridge.ts'
import type { AffinityTab, TabAffinityDecision, TabAffinityState } from '../background/tab-affinity.ts'
import { readDevToolsAllowance } from '../background/devtools-allowance.ts'
import { SitePolicySettings } from './SitePolicySettings.tsx'
import { DevLoopSettings } from './DevLoopSettings.tsx'
import { TaintBanner } from './TaintBanner.tsx'
import { TaintExemptionSettings } from './TaintExemptionSettings.tsx'
import { WatchersCard } from './WatchersCard.tsx'
import { connectPanel, PanelRpcError, type AutoReviewState, type AgentPauseState, type BridgeInstance, type DevToolsStatus, type DiscoveryStatus, type StandingStatus, type PanelApi, type PanelSettings } from './api.ts'
import { StepTimeline } from './StepTimeline.tsx'
import { AutoApproveControl } from './AutoApproveControl.tsx'
import { autoApproveOnFor } from './auto-approve-state.ts'
import { AgentControls } from './AgentControls.tsx'
import { LearningPanel } from './LearningPanel.tsx'
import { LearningSettings } from './LearningSettings.tsx'
import { renderMarkdown } from './markdown.ts'
import whaleUrl from '../../assets/icons/deepseek-256.png'
import type { ApprovalDecision, ApprovalDetail, ApprovalRequest } from '../security/approval.ts'
import {
  getUiLocale,
  getUiLocalePreference,
  saveUiLocalePreference,
  watchUiLocalePreference,
  type UiLocale,
  type UiLocalePreference,
} from '../i18n.ts'
import { PANEL_COPY, type PanelCopy } from './strings.ts'
import {
  applyUiScale,
  DEFAULT_UI_SCALE,
  formatUiScale,
  loadUiScale,
  saveUiScale,
  stepUiScale,
  uiScaleAtLimit,
} from './ui-scale.ts'
import {
  applyTheme,
  getThemePreference,
  saveThemePreference,
  watchSystemTheme,
  watchThemePreference,
  type ThemePreference,
} from './theme.ts'
import { canReturnToControlledTab } from './tab-handoff.ts'
import { QuestionCard } from './QuestionCard.tsx'
import { UpdateCard } from './UpdateCard.tsx'
import { UninstallCard } from './UninstallCard.tsx'
import { PairingCard } from './PairingCard.tsx'
import { MessageImages } from './MessageImages.tsx'
import type { QuestionAnswer } from './questions.ts'
import {
  hasPendingQuestion,
  questionReceiptDisposition,
  removePendingQuestion,
  upsertPendingQuestion,
} from './pending-questions.ts'
import { normalizeTrustedOrigin } from '../security/trusted-origins.ts'
import type { PageSelection } from '../selection.ts'
import {
  selectionPromptText,
  selectionSourceLabel,
  splitSelectionMessage,
} from './selection.ts'
import {
  allowDecision,
  approvalReadyForSession,
  approvalSessionToFocus,
  offersDevToolsTrust,
  offersEvalTrust,
  revealInvisible,
} from './approvals.ts'
import {
  browserTimeZone,
  draftImageDataUrl,
  parseImageAttachmentLimits,
  prepareImageFiles,
  promptContent,
  type DraftImage,
  type ImageAttachmentLimits,
} from './attachments.ts'
import { imageErrorMessage } from './image-errors.ts'
import { AssistantStreamView } from './assistant-stream.ts'
import { SessionObservations, type ProjectionChange, type SessionState } from './session-observations.ts'
import {
  canAcceptImageSelection,
  emptyComposerDraft,
  restoreSubmittedDraft,
  type ComposerDraft,
} from './composer.ts'
import { ConversationFollow, isScrollUpKey } from './scroll.ts'
import { SettingToggle } from './SettingToggle.tsx'
import { EntryAdd, EntryList, SettingRow, SettingsGroup, SettingsKitCopyContext, SettingsSection } from './SettingsKit.tsx'
import { downloadText, requestOptionalPermission, storedStepLabels } from './browser-helpers.ts'
import {
  isExperimentalPreset,
  isSelectablePreset,
  parseSessionPermissions,
  permissionLabel,
  requiresRiskConfirmation,
  type SessionPermissionDirectory,
} from './permissions.ts'
import {
  localSlashEntries,
  parseCommandDirectory,
  parseSkillDirectory,
  rankSlashEntries,
  resolveComposerLine,
  slashEntries,
  slashQuery,
  type ComposerCatalogs,
  type ComposerCommandDirectory,
  type ComposerSkillDirectory,
  type HostCommand,
  type HostSkill,
  type SlashEntry,
} from './commands.ts'
import {
  latestSessionTitle,
  projectedSessionTitle,
  resumableSessions,
  sessionAcceptsPrompts,
  sessionDisplayTitle,
  sessionTitleFromEvent,
  SessionRuntimeCache,
  type SessionPickerEntry,
} from './sessions.ts'

/** One rendered conversation row. */
import {
  appendLiveRow,
  appendToolStep,
  applyStepAudit,
  applyStepLabels,
  auditByCall,
  completeToolStep,
  resultFromEvent,
  stepFromCall,
  mergeHistoryRows,
  reconcileRows,
  pendingQuestionFromFrame,
  resolvedQuestionFromFrame,
  rowFromEvent,
  type Row,
  type PendingQuestion,
  type ResolvedQuestion,
  type SessionEventView,
} from './events.ts'

function normalizeWebOrigin(value: string): string | null {
  return normalizeTrustedOrigin(value) ?? null
}

/** One-line reason for an unavailable composer control, without raw stack text. */
function describeCatalogFailure(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause)
}

/**
 * The stable code a structured RPC failure carries, read structurally: the
 * error class identity is not part of the contract, and reading it as
 * `instanceof` would break any consumer that replaces the api module.
 */
function errorCodeOf(cause: unknown): string | undefined {
  return typeof cause === 'object' && cause !== null && typeof (cause as { code?: unknown }).code === 'string'
    ? (cause as { code: string }).code
    : undefined
}

/** True when the bridge predates a Host method the panel now calls. */
function isUnavailableMethod(cause: unknown): boolean {
  return errorCodeOf(cause) === 'not-found' || /is unavailable/iu.test(describeCatalogFailure(cause))
}

/**
 * True when DSH answered that it has no such conversation for this browser
 * (a restarted DSH that lost it, or one whose bridge no longer lists it), as
 * opposed to a read that merely failed.
 */
function isSessionGone(cause: unknown): boolean {
  const code = errorCodeOf(cause)
  // A bare `forbidden` is a policy refusal (a preset, a setting), not a missing conversation:
  // treating it as gone started a new chat over a conversation that still exists.
  if (code === 'not-found' || code === 'session-not-found') return true
  const message = cause instanceof Error ? cause.message : String(cause)
  return /is not available to the browser extension|session\b.*\bnot found|unknown session|no such session/iu.test(message)
}

/** True when the Host refused a command because the Session is still deferred. */
function isProvisionalFailure(cause: unknown): boolean {
  return errorCodeOf(cause) === 'provisional-session'
}

/** One editable API-relay profile in the settings view. */
interface RelayProfileDraft {
  /** Stable llm-pi-ai provider-route key; empty until first save mints it. */
  key: string
  name: string
  protocol: 'anthropic-messages' | 'openai-completions' | 'openai-codex-responses'
  baseUrl: string
  /** Typed token; empty means keep whatever is already stored. */
  token: string
  tokenConfigured: boolean
  modelsText: string
  setDefault: boolean
}

/** Route keys managed by the relay editor; core-owned routes are never touched. */
const RELAY_ROUTE_PREFIX = 'relay-'

/** One selectable entry from `session.models` for the composer chip list. */
interface SessionModelOption {
  provider: string
  providerName: string
  id: string
  name: string
  /** Reasoning efforts this model declares; empty when it declares none. */
  efforts: Array<{ id: string; name: string }>
}

/** Advisory directory snapshot used by the composer model switcher. */
interface SessionModelDirectory {
  current: { provider: string; model: string; reasoningEffort?: string } | null
  options: SessionModelOption[]
  routable: boolean | null
  /** Set when the last directory read failed, so the chip can explain itself. */
  error?: string
}

/** One pending risk confirmation before a preset switch is submitted. */
interface PermissionConfirmation {
  preset: string
  label: string
}

/**
 * Display names are free-form (CJK included); the route key needs the
 * ASCII shape the wire and credential refs expect, so CJK-heavy names
 * collapse to a stable name hash instead of being rejected.
 */
function relayRouteKey(name: string): string {
  const slug = name.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')
  if (slug !== '') return `${RELAY_ROUTE_PREFIX}${slug}`
  let hash = 5381
  for (let index = 0; index < name.length; index += 1) {
    hash = ((hash << 5) + hash + name.charCodeAt(index)) | 0
  }
  return `${RELAY_ROUTE_PREFIX}n${(hash >>> 0).toString(36)}`
}

function relayTokenRef(routeKey: string): string {
  const suffix = routeKey.slice(RELAY_ROUTE_PREFIX.length).replace(/[^a-zA-Z0-9]/g, '_').toUpperCase()
  return `DSH_RELAY_${suffix}_TOKEN`
}

function parseRelayModels(text: string): Array<{ id: string; contextWindow?: number }> {
  return text.split('\n').map((line) => line.trim()).filter((line) => line !== '').map((line) => {
    const [id, contextWindow] = line.split(',').map((part) => part.trim())
    const parsed = contextWindow === undefined || contextWindow === '' ? undefined : Number(contextWindow)
    return {
      id,
      ...(parsed !== undefined && Number.isFinite(parsed) && parsed > 0 ? { contextWindow: parsed } : {}),
    }
  }).filter((model) => model.id !== '')
}

/** Gateways report failures with the endpoint named; surface everything we got. */
function relayErrorText(cause: unknown): string {
  if (cause instanceof PanelRpcError) {
    const detailKeys = Object.keys(cause.details ?? {})
    const details = detailKeys.length > 0 ? ` ${JSON.stringify(cause.details).slice(0, 220)}` : ''
    return `${cause.message}${details}`
  }
  return cause instanceof Error ? cause.message : String(cause)
}

type DiscoveredModel = { id: string; contextWindow?: number }

/**
 * Anthropic-protocol routes have no native listing; the gateway still fails
 * them with a "no model listing" message whose wording varies, so match the
 * known phrasings instead of one brittle code.
 */
function isManualOnlyDiscovery(cause: unknown): boolean {
  if (!(cause instanceof PanelRpcError)) return false
  return cause.code.includes('unsupported')
    || /no model listing|models by hand/i.test(cause.message)
}

function isAuthFailure(cause: unknown): boolean {
  return cause instanceof PanelRpcError
    && (cause.code.includes('credential') || /\b401\b|\b403\b|invalid[ _-]?key/i.test(cause.message))
}

/** Extract image files from a paste or drop payload; empty when it carries none. */
export function transferredImageFiles(dataTransfer: DataTransfer | null): File[] {
  if (dataTransfer === null) return []
  const files: File[] = []
  for (const item of dataTransfer.items) {
    if (item.kind !== 'file' || !item.type.startsWith('image/')) continue
    const file = item.getAsFile()
    if (file !== null) files.push(file)
  }
  return files
}

async function discoverOnce(
  api: PanelApi,
  profile: RelayProfileDraft,
  attempt: { api: string; baseURL: string },
): Promise<DiscoveredModel[]> {
  const result = await api.rpc<{ models?: DiscoveredModel[] }>('llm.discoverModels', {
    settingsNs: 'llm-pi-ai',
    provider: profile.key !== '' ? profile.key : relayRouteKey(profile.name),
    api: attempt.api,
    baseURL: attempt.baseURL,
    ...(profile.token.trim() === '' ? {} : { apiKey: profile.token.trim() }),
  })
  return result.models ?? []
}

/**
 * Build the ordered discovery attempts for one draft. Anthropic-protocol
 * profiles have no native listing, so fall back to the relay's own
 * OpenAI-compatible listing endpoint (`<base>/v1/models`) — New API / One API
 * style stations serve it with the same token, and the returned ids are the
 * ones the Anthropic route accepts.
 */
async function discoverWithFallback(
  api: PanelApi,
  profile: RelayProfileDraft,
): Promise<{ models: DiscoveredModel[]; viaOpenaiListing: boolean }> {
  const base = profile.baseUrl.trim().replace(/\/+$/, '')
  const attempts: Array<{ api: string; baseURL: string; viaOpenaiListing: boolean }> = []
  if (profile.protocol === 'anthropic-messages') {
    attempts.push({ api: 'openai-completions', baseURL: `${base}/v1`, viaOpenaiListing: true })
    attempts.push({ api: 'openai-completions', baseURL: base, viaOpenaiListing: true })
  } else {
    attempts.push({ api: profile.protocol, baseURL: base, viaOpenaiListing: false })
    if (!base.includes('/v1')) {
      attempts.push({ api: profile.protocol, baseURL: `${base}/v1`, viaOpenaiListing: false })
    }
  }

  let lastCause: unknown
  for (const attempt of attempts) {
    try {
      const models = await discoverOnce(api, profile, attempt)
      if (models.length > 0) {
        return { models, viaOpenaiListing: attempt.viaOpenaiListing }
      }
      lastCause = new PanelRpcError('model-discovery-failed', 'the endpoint listed no models', {
        baseURL: attempt.baseURL,
      })
    } catch (cause) {
      lastCause = cause
      if (isAuthFailure(cause)) break
    }
  }
  throw lastCause ?? new PanelRpcError('model-discovery-failed', 'model discovery failed', {})
}

function SettingsIcon(): React.JSX.Element {
  return (
    <svg viewBox="0 0 20 20" aria-hidden="true">
      <path d="M10 7.35A2.65 2.65 0 1 0 10 12.65 2.65 2.65 0 0 0 10 7.35Z" />
      <path d="M16.15 11.2a6.4 6.4 0 0 0 0-2.4l1.18-.91-1.5-2.6-1.4.57a6.3 6.3 0 0 0-2.08-1.2L12.15 3h-3l-.2 1.66a6.3 6.3 0 0 0-2.08 1.2l-1.4-.57-1.5 2.6 1.18.91a6.4 6.4 0 0 0 0 2.4l-1.18.91 1.5 2.6 1.4-.57a6.3 6.3 0 0 0 2.08 1.2l.2 1.66h3l.2-1.66a6.3 6.3 0 0 0 2.08-1.2l1.4.57 1.5-2.6-1.18-.91Z" />
    </svg>
  )
}

function StopIcon(): React.JSX.Element {
  return (
    <svg viewBox="0 0 20 20" aria-hidden="true">
      <rect x="5.5" y="5.5" width="9" height="9" rx="1.5" />
    </svg>
  )
}

function PlusIcon(): React.JSX.Element {
  return (
    <svg viewBox="0 0 20 20" aria-hidden="true">
      <path d="M10 4.5v11M4.5 10h11" />
    </svg>
  )
}

function TrashIcon(): React.JSX.Element {
  return (
    <svg viewBox="0 0 20 20" aria-hidden="true">
      <path d="M4 6h12M8 6V4.5A1.5 1.5 0 0 1 9.5 3h1A1.5 1.5 0 0 1 12 4.5V6m-7 0 .7 9.1A2 2 0 0 0 7.7 17h4.6a2 2 0 0 0 2-1.9L15 6M8.25 9v4.5M11.75 9v4.5" />
    </svg>
  )
}

function ChevronDownIcon(): React.JSX.Element {
  return (
    <svg viewBox="0 0 20 20" aria-hidden="true">
      <path d="m5.5 7.5 4.5 4.5 4.5-4.5" />
    </svg>
  )
}

function SendIcon(): React.JSX.Element {
  return (
    <svg viewBox="0 0 20 20" aria-hidden="true">
      <path d="M10 15.5v-11M5.5 9 10 4.5 14.5 9" />
    </svg>
  )
}

function AttachmentIcon(): React.JSX.Element {
  return (
    <svg viewBox="0 0 20 20" aria-hidden="true">
      <path d="m7.25 10.75 4.9-4.9a2.3 2.3 0 0 1 3.25 3.25l-6.2 6.2a3.55 3.55 0 1 1-5.02-5.02l6.2-6.2" />
    </svg>
  )
}

function QuoteIcon(): React.JSX.Element {
  return (
    <svg viewBox="0 0 20 20" aria-hidden="true">
      <path d="M8.4 5.5 6.9 8.2h1.9v4.8H4.5V8.5l2-3h1.9Zm7 0L13.9 8.2h1.9v4.8h-4.3V8.5l2-3h1.9Z" />
    </svg>
  )
}

function BackIcon(): React.JSX.Element {
  return (
    <svg viewBox="0 0 20 20" aria-hidden="true">
      <path d="m12.5 4.5-5.5 5.5 5.5 5.5" />
    </svg>
  )
}

function TextSizeIcon(): React.JSX.Element {
  return (
    <svg viewBox="0 0 20 20" aria-hidden="true">
      <path d="M2.5 14.5 6.25 5h1.5l3.75 9.5M4.1 11.4h5.8" />
      <path d="M12.4 14.5 15 7.6h1.1l2.6 6.9M13.5 12.4h4.1" />
    </svg>
  )
}

function MinusIcon(): React.JSX.Element {
  return (
    <svg viewBox="0 0 20 20" aria-hidden="true">
      <path d="M5 10h10" />
    </svg>
  )
}

function ShieldIcon(): React.JSX.Element {
  return (
    <svg viewBox="0 0 20 20" aria-hidden="true">
      <path d="M10 2.5 16 5v4.2c0 3.8-2.45 6.45-6 8.3-3.55-1.85-6-4.5-6-8.3V5l6-2.5Z" />
      <path d="M10 6.5v4M10 13.5h.01" />
    </svg>
  )
}

/** Stepper for the panel-wide text scale; see `ui-scale.ts` for the model. */
function TextSizePanel({
  scale,
  copy,
  onStep,
  onReset,
}: {
  scale: number
  copy: PanelCopy
  onStep: (direction: 1 | -1) => void
  onReset: () => void
}): React.JSX.Element {
  return (
    <section className="text-size-panel" aria-label={copy.textSize.title}>
      <strong>{copy.textSize.title}</strong>
      <div className="text-size-stepper">
        <button type="button" disabled={uiScaleAtLimit(scale, -1)}
          onClick={() => onStep(-1)}
          aria-label={copy.textSize.smaller} title={copy.textSize.smaller}>
          <MinusIcon />
        </button>
        <span className="text-size-value" role="status"
          aria-label={copy.textSize.value(formatUiScale(scale))}>{formatUiScale(scale)}</span>
        <button type="button" disabled={uiScaleAtLimit(scale, 1)}
          onClick={() => onStep(1)}
          aria-label={copy.textSize.larger} title={copy.textSize.larger}>
          <PlusIcon />
        </button>
      </div>
      <button type="button" className="text-size-reset" disabled={scale === DEFAULT_UI_SCALE}
        onClick={onReset}>{copy.textSize.reset}</button>
    </section>
  )
}

function tabLabel(tab: AffinityTab | null, unknownTab: string): string {
  const title = tab?.title.trim()
  if (title !== undefined && title !== '') return title
  try {
    const hostname = new URL(tab?.url ?? '').hostname
    return hostname === '' ? unknownTab : hostname
  } catch {
    return unknownTab
  }
}

function TabAffinityBanner({
  state,
  copy,
  onDecision,
  onReturn,
  returnPending,
}: {
  state: TabAffinityState | null
  copy: PanelCopy
  onDecision: (decision: TabAffinityDecision) => void
  onReturn: () => void
  returnPending: boolean
}): React.JSX.Element | null {
  if (state === null || state.status === 'unbound' || state.status === 'following') return null
  const controlled = tabLabel(state.controlled, copy.tabHandoff.closedTab)
  const active = tabLabel(state.active, copy.tabHandoff.unknownTab)
  const lost = state.status === 'lost'
  const handoff = state.status === 'handoff'
  const title = lost
    ? copy.tabHandoff.lostTitle
    : handoff
      ? copy.tabHandoff.questionTitle
      : copy.tabHandoff.backgroundTitle(controlled)
  const body = lost
    ? copy.tabHandoff.lostBody
    : handoff
      ? copy.tabHandoff.questionBody(controlled, active)
      : state.pinned
        ? copy.tabHandoff.pinnedBody(active)
        : copy.tabHandoff.backgroundBody(active)

  return (
    <section className={`tab-affinity ${state.status}`} role={handoff || lost ? 'alert' : 'status'}>
      <div className="tab-affinity-heading">
        <span className="eyebrow">{copy.tabHandoff.eyebrow}</span>
        <strong>{title}</strong>
      </div>
      <div className="tab-affinity-route" aria-hidden="true">
        <span className={`tab-affinity-node ${lost ? 'closed' : 'controlled'}`}>
          <small>{copy.tabHandoff.assistant}</small>
          <span title={controlled}>{controlled}</span>
        </span>
        <span className="tab-affinity-arrow">→</span>
        <span className="tab-affinity-node active">
          <small>{copy.tabHandoff.you}</small>
          <span title={active}>{active}</span>
        </span>
      </div>
      <p>{body}</p>
      <div className="tab-affinity-actions">
        {canReturnToControlledTab(state) && (
          <button
            type="button"
            className="return"
            onClick={onReturn}
            disabled={returnPending}
            aria-busy={returnPending}
          >
            {copy.tabHandoff.returnToAssistant}
          </button>
        )}
        {handoff && <button className="keep" onClick={() => onDecision('keep')}>{copy.tabHandoff.keep}</button>}
        {state.active !== null && (
          <button className="follow" onClick={() => onDecision('follow')}>
            {lost ? copy.tabHandoff.useCurrent : handoff ? copy.tabHandoff.follow : copy.tabHandoff.followCurrent}
          </button>
        )}
        {handoff && (
          <button className="keep-always" onClick={() => onDecision('keep-always')}>
            {copy.tabHandoff.keepAlways}
          </button>
        )}
        {!handoff && !lost && state.pinned && (
          <button className="keep-always" onClick={() => onDecision('ask-again')}>
            {copy.tabHandoff.askAgain}
          </button>
        )}
      </div>
    </section>
  )
}

/**
 * One payload section of an approval card. Everything is rendered as plain
 * React text (never markdown/HTML), untruncated, with invisible and bidi
 * characters made visible, so the user approves exactly what will run.
 */
function ApprovalDetailView({ detail, copy }: { detail: ApprovalDetail; copy: PanelCopy }): React.JSX.Element {
  const [revealed, setRevealed] = useState(false)
  switch (detail.kind) {
    case 'code':
      return (
        <details className="approval-payload" open>
          <summary>{copy.approval.codeLabel(detail.value.length)}</summary>
          <pre className="approval-code"><code>{revealInvisible(detail.value)}</code></pre>
        </details>
      )
    case 'text':
      return (
        <div className="approval-payload">
          <div className="approval-payload-head">
            <span>{detail.label ?? copy.approval.typedTextLabel}</span>
            {detail.masked && (
              <button type="button" className="approval-reveal" onClick={() => { setRevealed((value) => !value) }}>
                {revealed ? copy.approval.hide : copy.approval.reveal}
              </button>
            )}
          </div>
          {detail.masked && !revealed
            ? <p className="approval-masked">{'•'.repeat(Math.min(detail.value.length, 12))} <small>{copy.approval.maskedText(detail.value.length)}</small></p>
            : <pre className="approval-code"><code>{revealInvisible(detail.value)}</code></pre>}
        </div>
      )
    case 'paths':
      return (
        <div className="approval-payload">
          <div className="approval-payload-head"><span>{copy.approval.pathsLabel(detail.values.length)}</span></div>
          <ul className="approval-paths">
            {detail.values.map((path, index) => <li key={index}><code>{revealInvisible(path)}</code></li>)}
          </ul>
        </div>
      )
    case 'rows': {
      // One line per row in plain words; the list is folded, each row's raw steps are folded again.
      const first = detail.rows[0]
      const last = detail.rows.at(-1)
      return (
        <div className="approval-payload">
          {first !== undefined && <p className="approval-rows-sample">{copy.approval.rowsFirst} {revealInvisible(first.label)}</p>}
          {last !== undefined && detail.rows.length > 1 && <p className="approval-rows-sample">{copy.approval.rowsLast} {revealInvisible(last.label)}</p>}
          <details className="approval-rows">
            <summary>{copy.approval.rowsLabel(detail.rows.length)}</summary>
            <ol className="approval-rows-list">
              {detail.rows.map((row, index) => (
                <li key={index}>
                  <details>
                    <summary>{revealInvisible(row.label)}</summary>
                    <pre className="approval-code"><code>{revealInvisible(row.payload)}</code></pre>
                  </details>
                </li>
              ))}
            </ol>
          </details>
        </div>
      )
    }
    case 'url':
      return (
        <div className="approval-payload">
          <div className="approval-payload-head"><span>{copy.approval.urlLabel}</span></div>
          <code className="approval-url">{revealInvisible(detail.url.href)}</code>
          {detail.url.params.length > 0 && (
            <>
              <div className="approval-payload-head"><span>{copy.approval.queryParams}</span></div>
              <dl className="approval-params">
                {detail.url.params.map((param, index) => (
                  <div key={index} className={param.flag === undefined ? undefined : 'flagged'}>
                    <dt>{param.source === 'fragment' ? '#' : ''}{revealInvisible(param.name)}</dt>
                    <dd>
                      <code>{revealInvisible(param.value)}</code>
                      {param.flag !== undefined && (
                        <span className="approval-flag">{param.flag === 'long' ? copy.approval.flagLong : copy.approval.flagEntropy}</span>
                      )}
                    </dd>
                  </div>
                ))}
              </dl>
            </>
          )}
          {detail.url.fragment !== '' && (
            <dl className="approval-params">
              <div className={detail.url.fragmentFlag === undefined ? undefined : 'flagged'}>
                <dt>{copy.approval.fragmentLabel}</dt>
                <dd><code>{revealInvisible(detail.url.fragment)}</code></dd>
              </div>
            </dl>
          )}
          {detail.url.risky && <p className="approval-note warning">{copy.approval.urlRiskNote}</p>}
        </div>
      )
    case 'payload':
      return (
        <details className="approval-payload" open>
          <summary>{copy.approval.payloadLabel}</summary>
          <pre className="approval-code"><code>{revealInvisible(detail.value)}</code></pre>
        </details>
      )
    case 'flags':
      return (
        <div className="approval-payload warning">
          <div className="approval-payload-head"><span>{copy.approval.flagsLabel}</span></div>
          <ul className="approval-paths">
            {detail.values.map((flag) => <li key={flag}>{copy.approval.flagDescriptions[flag] ?? flag}</li>)}
          </ul>
        </div>
      )
  }
}


/** The bridge refused a prompt or change because DSH, not the panel, started this conversation. */
function isHostSessionRefusal(cause: unknown): boolean {
  if (!(cause instanceof PanelRpcError) || cause.code !== 'forbidden') return false
  const details = cause.details
  return (typeof details === 'object' && details !== null && (details as { notBridgeSession?: unknown }).notBridgeSession === true)
    // Bridges older than the flag say it only in the message.
    || cause.message.includes('was not created by the browser extension')
}

export function ApprovalDialog({
  request,
  onDecision,
  onKillSwitch,
  copy,
}: {
  request: ApprovalRequest
  onDecision: (decision: ApprovalDecision) => void
  /** The modal covers the toolbar, so it carries its own stop button. */
  onKillSwitch?: () => void
  copy: PanelCopy
}): React.JSX.Element {
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') onDecision('deny')
    }
    window.addEventListener('keydown', onKeyDown)
    return () => { window.removeEventListener('keydown', onKeyDown) }
  }, [request.id, onDecision])

  const devTools = request.devTools === true
  const [trustEval, setTrustEval] = useState(false)
  return (
    <div className="approval-backdrop">
      <section className="approval-dialog" role="alertdialog" aria-modal="true" aria-labelledby="approval-title">
        <div className="approval-rail" aria-hidden="true" />
        <div className="approval-heading">
          <span className="approval-shield"><ShieldIcon /></span>
          <div>
            <span className="eyebrow">{copy.approval.eyebrow}</span>
            <h2 id="approval-title">
              {devTools ? copy.approval.devToolsTitle : request.kind === 'read' ? copy.approval.readTitle : copy.approval.actionTitle}
            </h2>
          </div>
        </div>
        {request.requester !== undefined && (
          <div className="approval-detail approval-requester">
            <span>{copy.approval.requestedBy}</span>
            <strong>{copy.approval.mcpClient(request.requester)}</strong>
          </div>
        )}
        {request.machine !== undefined && (
          <div className="approval-detail approval-requester">
            <span>{copy.approval.requestedBy}</span>
            <strong>{copy.approval.machine(request.machine)}</strong>
          </div>
        )}
        {request.devLoopFor !== undefined && (
          <div className="approval-detail approval-requester">
            <span>{copy.approval.requestedBy}</span>
            <strong>{copy.approval.devLoop(request.devLoopFor)}</strong>
          </div>
        )}
        <div className="approval-detail">
          <span>{copy.approval.request}</span>
          <strong>{revealInvisible(request.summary)}</strong>
          {/* How the call addresses its element and where the page shows it: plain text, the quoted parts are the page's. */}
          {request.targetNote !== undefined && <small className="approval-target-note">{revealInvisible(request.targetNote)}</small>}
        </div>
        {/* Auto approve's reviewer looked at this card and left it to the user: its line, attributed (the reason is model text). */}
        {request.autoReviewNote !== undefined && (
          <p className="approval-auto-review" role="note">{revealInvisible(request.autoReviewNote)}</p>
        )}
        <div className="approval-origins">
          <span>{copy.approval.origins}</span>
          {request.origins.length === 0
            ? <code className="unknown">{copy.approval.unknownOrigin}</code>
            : request.origins.map((origin) => <code key={origin}>{origin}</code>)}
        </div>
        {(request.details ?? []).map((detail, index) => (
          <ApprovalDetailView key={`${request.id}:${index}`} detail={detail} copy={copy} />
        ))}
        {request.perCallOnly === true && <p className="approval-note">{copy.approval.perCallNote}</p>}
        {offersEvalTrust(request) && (
          <label className="approval-trust-eval">
            <input type="checkbox" checked={trustEval} onChange={(event) => { setTrustEval(event.target.checked) }} />
            <span>{copy.approval.trustEval(request.grantOrigin!)}</span>
          </label>
        )}
        <div className="approval-actions">
          <button className="deny" autoFocus onClick={() => onDecision('deny')}>{copy.approval.deny}</button>
          <button className="allow" onClick={() => {
            const decision = allowDecision(request, trustEval)
            if (request.permission === undefined) {
              onDecision(decision)
              return
            }
            // Started inside the click: the browser grants optional
            // permissions only from a user gesture. The decision follows the
            // browser's own prompt; the tool reports a refusal itself.
            void requestOptionalPermission(request.permission).finally(() => { onDecision(decision) })
          }}>{copy.approval.allowOnce}</button>
          {!devTools && request.kind === 'read' && (
            <button className="read-always" onClick={() => onDecision('always-allow-reads')}>{copy.approval.alwaysAllowReads}</button>
          )}
          {!devTools && request.kind === 'action' && request.canTrust && request.origins.length === 1 && (
            <button className="session-trust" onClick={() => onDecision('trust-session')}>{copy.approval.trustSession}</button>
          )}
          {offersDevToolsTrust(request) && (
            <button className="session-trust" onClick={() => onDecision('trust-session')}>{copy.approval.trustDevToolsOrigin(request.grantOrigin!)}</button>
          )}
          {onKillSwitch !== undefined && (
            <button className="kill-switch-inline" onClick={onKillSwitch} title={copy.killSwitch.engageHint}>{copy.killSwitch.engage}</button>
          )}
        </div>
        {request.binding !== undefined && (
          <small className="approval-fingerprint">{copy.approval.fingerprint}: <code>{request.binding.slice(0, 16)}</code></small>
        )}
        <small className="approval-footnote">
          {devTools
            ? copy.approval.devToolsFootnote
            : request.kind === 'read'
              ? copy.approval.readFootnote
              : copy.approval.actionFootnote}
        </small>
      </section>
    </div>
  )
}

/**
 * One-line description of the current developer-tools state.
 *
 * Before the background reports anything, the truthful description is the
 * default posture: the capability is off and every call asks for approval.
 */
/** Whether the reported state carries a failure worth emphasizing. */
function hasDevToolsError(status: DevToolsStatus | null): boolean {
  return status !== null && status.error !== undefined && status.error !== ''
}

function devToolsStatusText(status: DevToolsStatus | null, copy: PanelCopy): string {
  if (status === null) return copy.settings.devToolsOff
  if (!status.supported) return copy.settings.devToolsUnsupported
  if (status.error !== undefined && status.error !== '') return `${copy.settings.devToolsError} ${status.error}`
  // An attachment can also come from trusted input while the developer-tools
  // allowance is off; report the live attachment before the setting's default.
  if (status.attached) return `${copy.settings.devToolsAttached}${status.tabId === undefined ? '' : ` (tab ${status.tabId})`}`
  if (!status.enabled) return copy.settings.devToolsOff
  return copy.settings.devToolsIdle
}

/**
 * A page quote: the highlighted text plus where it came from. The quote is
 * page-authored, so it renders as plain text and never as markdown.
 */
function SelectionQuote({
  selection,
  copy,
  label,
  onRemove,
}: {
  selection: { title: string; url: string; quote: string; truncated: boolean }
  copy: PanelCopy
  label: string
  onRemove?: () => void
}): React.JSX.Element {
  const source = selectionSourceLabel(selection)
  return (
    <div className="page-selection">
      <blockquote className="page-selection-quote" title={selection.quote}>
        {selection.quote}
        {selection.truncated && <span className="page-selection-truncated"> {copy.app.selectionTruncated}</span>}
      </blockquote>
      <div className="page-selection-meta">
        <span className="page-selection-chip">
          <QuoteIcon />
          <span>{label}</span>
          {onRemove !== undefined && (
            <button
              type="button"
              aria-label={copy.app.removeSelection}
              title={copy.app.removeSelection}
              onClick={onRemove}
            >×</button>
          )}
        </span>
        {source !== '' && <span className="page-selection-source" title={selection.url}>{source}</span>}
      </div>
    </div>
  )
}

/**
 * One conversation row body. Memoized: rows are immutable (append/merge copy
 * the array but reuse row objects), so markdown is re-parsed only when a
 * row's text actually changes — typing must not re-render every message.
 */
const MessageBody = memo(function MessageBody({
  row,
  sessionId,
  api,
  copy,
}: {
  row: Row
  sessionId: string
  api: PanelApi
  copy: PanelCopy
}): React.JSX.Element {
  if (row.kind === 'user' || row.kind === 'assistant') {
    // A user message may carry a page quote; show the quote, not its fence.
    const attached = row.kind === 'user' ? splitSelectionMessage(row.text) : null
    const text = attached === null ? row.text : attached.message
    return (
      <div className="body message-body md">
        <MessageImages
          images={row.images ?? []}
          sessionId={sessionId}
          api={api}
          align={row.kind === 'user' ? 'end' : 'start'}
          copy={copy}
        />
        {attached !== null && (
          <SelectionQuote
            selection={attached.selection}
            copy={copy}
            label={copy.app.selectionAttached}
          />
        )}
        {text.trim() !== '' && <div className="md" dangerouslySetInnerHTML={{ __html: renderMarkdown(text) }} />}
      </div>
    )
  }
  return <pre>{row.text}</pre>
})

interface HistoryPage {
  events: { event: SessionEventView }[]
  assistantStream?: unknown
  snapshotId?: string
  projections?: {
    asOfSeq: number
    values: Record<string, unknown>
  }
}

export function App(): React.JSX.Element {
  const [locale, setLocale] = useState<UiLocale>(() => getUiLocale())
  const [localePreference, setLocalePreference] = useState<UiLocalePreference>(() => getUiLocalePreference())
  const [themePreference, setThemePreference] = useState<ThemePreference>(() => getThemePreference())
  const copy = PANEL_COPY[locale]
  const [api] = useState<PanelApi>(() => connectPanel())
  const [state, setState] = useState<BridgeState>('stopped')
  const [caps, setCaps] = useState<BridgeCaps | null>(null)
  const [settings, setSettings] = useState<PanelSettings | null>(null)
  const [rows, setRows] = useState<Row[]>([])
  const [streamRow, setStreamRow] = useState<Row | null>(null)
  const [draft, setDraft] = useState<ComposerDraft<DraftImage>>(() => emptyComposerDraft())
  const input = draft.text
  const draftImages = draft.images
  const [selection, setSelection] = useState<PageSelection | null>(null)
  const [imageLimits, setImageLimits] = useState<ImageAttachmentLimits | null>(null)
  const [addingImages, setAddingImages] = useState(false)
  const [busy, setBusy] = useState(false)
  const [working, setWorking] = useState(false)
  const [continuable, setContinuable] = useState(false)
  const [stopping, setStopping] = useState(false)
  const [showSettings, setShowSettings] = useState(false)
  const [uiScale, setUiScale] = useState(DEFAULT_UI_SCALE)
  const uiScaleRef = useRef(DEFAULT_UI_SCALE)
  const uiScaleChosenRef = useRef(false)
  const [showTextSize, setShowTextSize] = useState(false)
  const [approvalQueue, setApprovalQueue] = useState<ApprovalRequest[]>([])
  const [tabAffinity, setTabAffinity] = useState<TabAffinityState | null>(null)
  const [tabAffinityReturnPending, setTabAffinityReturnPending] = useState(false)
  const [trustedOriginInput, setTrustedOriginInput] = useState('')
  // What the settings form held when it was last loaded or saved; the form is
  // "dirty" (and the Save bar shows) while it differs from this.
  const [settingsBaseline, setSettingsBaseline] = useState<PanelSettings | null>(null)
  const [relayBaseline, setRelayBaseline] = useState<string | null>(null)
  const [settingsSaveError, setSettingsSaveError] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  // Conversations started in DSH itself: the bridge refuses prompts and changes from the panel (reply in DSH).
  const [hostSessionIds, setHostSessionIds] = useState<ReadonlySet<string>>(() => new Set())
  const noteHostSession = (id: string): void => { setHostSessionIds((current) => current.has(id) ? current : new Set([...current, id])) }
  const [showSessionPicker, setShowSessionPicker] = useState(false)
  const [loadingSessions, setLoadingSessions] = useState(false)
  const [sessionChanging, setSessionChanging] = useState(false)
  const [sessionList, setSessionList] = useState<SessionPickerEntry[]>([])
  const [relayProfiles, setRelayProfiles] = useState<RelayProfileDraft[]>([])
  const [relayLoaded, setRelayLoaded] = useState(false)
  const [relayNotice, setRelayNotice] = useState<string | null>(null)
  const [relayBusy, setRelayBusy] = useState(false)
  const [sessionModels, setSessionModels] = useState<SessionModelDirectory | null>(null)
  const [modelSelecting, setModelSelecting] = useState(false)
  const [showModelPicker, setShowModelPicker] = useState(false)
  const modelPickerRef = useRef<HTMLDivElement | null>(null)
  const [sessionPermissions, setSessionPermissions] = useState<SessionPermissionDirectory | null>(null)
  const [permissionBusy, setPermissionBusy] = useState(false)
  const [showPermissionPicker, setShowPermissionPicker] = useState(false)
  const [permissionConfirm, setPermissionConfirm] = useState<PermissionConfirmation | null>(null)
  const [permissionError, setPermissionError] = useState<string | null>(null)
  const permissionPickerRef = useRef<HTMLDivElement | null>(null)
  const [commandDirectory, setCommandDirectory] = useState<ComposerCommandDirectory | null>(null)
  const [skillDirectory, setSkillDirectory] = useState<ComposerSkillDirectory | null>(null)
  const [showSlashMenu, setShowSlashMenu] = useState(false)
  const [slashIndex, setSlashIndex] = useState(0)
  const [notice, setNotice] = useState<string | null>(null)
  const slashMenuRef = useRef<HTMLDivElement | null>(null)
  const caretRef = useRef(0)
  const composerCatalogsRef = useRef<{ commands: HostCommand[]; skills: HostSkill[] }>({
    commands: [],
    skills: [],
  })
  const [sessionTitle, setSessionTitle] = useState<string | null>(null)
  const [resumeHint, setResumeHint] = useState<{ ready: boolean; sessionId: string | null }>({ ready: false, sessionId: null })
  const [questions, setQuestions] = useState<PendingQuestion[]>([])
  const [questionSubmissions, setQuestionSubmissions] = useState<ResolvedQuestion[]>([])
  const approvalQueueRef = useRef<ApprovalRequest[]>([])
  const questionsRef = useRef<PendingQuestion[]>([])
  const questionSubmissionsRef = useRef<ResolvedQuestion[]>([])
  const stoppingRef = useRef(false)
  const addingImagesRef = useRef(false)
  const sendingRef = useRef(false)
  const fileInputRef = useRef<HTMLInputElement | null>(null)
  const observationsRef = useRef(new SessionObservations())
  const modelRequestRef = useRef(0)
  const permissionRequestRef = useRef(0)
  const sessionChangingRef = useRef(false)
  const sessionTransitionRef = useRef(0)
  const sessionInitializationRef = useRef(false)
  const sessionRuntimeRef = useRef(new SessionRuntimeCache())
  const assistantStreamsRef = useRef(new Map<string, AssistantStreamView>())
  const followSnapshotsRef = useRef(new Map<string, {
    id: string
    suffix: SessionEventView[]
    applied?: true
    overflow?: true
  }>())
  const pendingHistoriesRef = useRef(new Map<string, { sessionId: string; history: HistoryPage }>())
  const streamRefreshRef = useRef(new Set<string>())
  const seqRef = useRef(0)
  const sessionRef = useRef<string | null>(null)
  const scrollRef = useRef<HTMLDivElement | null>(null)
  // Whether the thread follows its newest content (see ConversationFollow).
  const followRef = useRef(new ConversationFollow())
  const atBottomRef = useRef(true)
  const [atBottom, setAtBottom] = useState(true)

  const nextSeq = (): number => { seqRef.current += 1; return seqRef.current }

  function setFollowing(next: boolean): void {
    atBottomRef.current = next
    setAtBottom((current) => current === next ? current : next)
  }

  function pinToBottom(element: HTMLDivElement): void {
    element.scrollTo({ top: element.scrollHeight, behavior: 'instant' })
    followRef.current.pinned(element)
  }

  function syncScrollBottom(): void {
    const element = scrollRef.current
    if (element === null) return
    const { following, pin } = followRef.current.onScroll(element)
    if (pin) pinToBottom(element)
    setFollowing(following)
  }

  /** The scrollport or its content changed size: a following thread stays at the newest content. */
  function syncScrollResize(): void {
    const element = scrollRef.current
    if (element === null) return
    if (followRef.current.onResize(element)) pinToBottom(element)
    setFollowing(followRef.current.isFollowing)
  }

  function stickConversationToBottom(): void {
    followRef.current.stick()
    setFollowing(true)
  }

  function scrollMessagesToBottom(behavior: ScrollBehavior = 'smooth'): void {
    const element = scrollRef.current
    if (element === null) return
    stickConversationToBottom()
    element.scrollTo({ top: element.scrollHeight, behavior })
  }
  const question = questions[0] ?? null
  const questionSubmitting = question !== null && hasPendingQuestion(questionSubmissions, question)
  const sessionSwitchBlocked = sessionChanging || busy || addingImages || stopping
    || questions.length > 0 || approvalQueue.length > 0
  const sessionReady = sessionAcceptsPrompts(
    state === 'connected',
    sessionChanging,
    sessionRef.current,
  )

  function replaceQuestions(next: PendingQuestion[]): void {
    questionsRef.current = next
    setQuestions(next)
  }

  function updateApprovalQueue(update: (current: ApprovalRequest[]) => ApprovalRequest[]): void {
    setApprovalQueue((current) => {
      const next = update(current)
      approvalQueueRef.current = next
      return next
    })
  }

  function removeQuestion(target: ResolvedQuestion): void {
    sessionRuntimeRef.current.resolveQuestion(target)
    replaceQuestions(removePendingQuestion(questionsRef.current, target))
    setQuestionBusy(target, false)
  }

  function clearQuestions(): void {
    replaceQuestions([])
    questionSubmissionsRef.current = []
    setQuestionSubmissions([])
  }

  function setQuestionBusy(target: PendingQuestion | ResolvedQuestion, next: boolean): void {
    const current = questionSubmissionsRef.current
    const updated = next
      ? hasPendingQuestion(current, target)
        ? current
        : [...current, { sessionId: target.sessionId, rpcId: target.rpcId }]
      : removePendingQuestion(current, target)
    questionSubmissionsRef.current = updated
    setQuestionSubmissions(updated)
  }

  // Text size: the stylesheet reads --ui-scale, so seed the document from
  // storage before the first paint the user notices, then keep the two in step.
  // A choice made while the read is still in flight has already been persisted,
  // so the late seed must not overwrite it and revert what the user sees.
  useEffect(() => {
    void loadUiScale().then((stored) => {
      if (uiScaleChosenRef.current) return
      uiScaleRef.current = stored
      setUiScale(stored)
      applyUiScale(stored)
    })
  }, [])

  // The stepper emits a direction, not a value: resolving the next step against
  // the ref keeps a fast double-click from computing both steps off the same
  // stale render and silently collapsing them into one.
  function changeUiScale(next: number): void {
    uiScaleChosenRef.current = true
    uiScaleRef.current = next
    setUiScale(next)
    applyUiScale(next)
    saveUiScale(next)
  }

  // UI language: the choice lives in storage (see `i18n.ts`), so this view
  // applies it immediately and keeps the document language/title in sync. The
  // watcher catches a change made from another side-panel window.
  useEffect(() => {
    document.documentElement.lang = locale === 'zh' ? 'zh-CN' : 'en'
    document.title = copy.documentTitle
  }, [locale, copy])

  useEffect(() => watchUiLocalePreference((preference) => {
    setLocalePreference(preference)
    setLocale(getUiLocale())
  }), [])

  function changeUiLocale(next: UiLocalePreference): void {
    saveUiLocalePreference(next)
    setLocalePreference(getUiLocalePreference())
    setLocale(getUiLocale())
  }

  // Colour theme: `theme.ts` owns the document attribute and the storage; this
  // view only mirrors the preference for the Settings control. `main.tsx`
  // applies the theme before React renders; applying it again here keeps a
  // panel mounted any other way consistent. The storage watcher catches a
  // change made from another side-panel window, and the system watcher keeps
  // an `auto` panel in step with the browser/OS scheme.
  useEffect(() => {
    applyTheme(getThemePreference())
    const stopPreference = watchThemePreference(setThemePreference)
    const stopSystem = watchSystemTheme()
    return () => {
      stopPreference()
      stopSystem()
    }
  }, [])

  function changeTheme(next: ThemePreference): void {
    setThemePreference(saveThemePreference(next))
  }

  // Settings: seed from storage, then let the panel own the form. Read again
  // after the background changed them on its own (the taint banner's "Trust"),
  // so a later Save cannot write a stale copy over that change.
  const loadStoredSettings = useCallback((): void => {
    void chrome.storage.local.get('dshSettings').then((stored) => {
      const raw = stored.dshSettings as Partial<PanelSettings> | undefined
      const seeded: PanelSettings = {
        bridgeUrl: raw?.bridgeUrl ?? '',
        token: raw?.token ?? '',
        sharePageContent: raw?.sharePageContent ?? 'auto',
        unrestrictedBrowserAccess: raw?.unrestrictedBrowserAccess ?? false,
        // Shown as on only while its time window is open (devtools-allowance.ts).
        ...readDevToolsAllowance(raw?.allowDevTools, raw?.allowDevToolsUntil, Date.now()),
        trustedActionOrigins: raw?.trustedActionOrigins ?? [],
        approvalNotifications: raw?.approvalNotifications ?? true,
        catchPageDialogs: raw?.catchPageDialogs ?? false,
        autoResumeSession: raw?.autoResumeSession ?? true,
        approvalTimeoutMinutes: raw?.approvalTimeoutMinutes ?? 10,
        siteRules: raw?.siteRules ?? [],
        siteDefaultsEnabled: raw?.siteDefaultsEnabled ?? true,
        strictSites: raw?.strictSites ?? [],
        settingsVersion: raw?.settingsVersion ?? 1,
        showAgentOverlay: raw?.showAgentOverlay ?? true,
        allowPageWatchers: raw?.allowPageWatchers ?? false,
        taintExemptLocalPages: raw?.taintExemptLocalPages ?? true,
        taintExemptTrustedSites: raw?.taintExemptTrustedSites ?? true,
        taintLocalOrigins: raw?.taintLocalOrigins ?? [],
        taintTrustedSites: raw?.taintTrustedSites ?? [],
        taintTrustConfirmed: raw?.taintTrustConfirmed ?? [],
        autoApproveDefault: raw?.autoApproveDefault ?? false,
      }
      setSettings(seeded)
      setSettingsBaseline(seeded)
    })
  }, [])
  useEffect(() => { loadStoredSettings() }, [loadStoredSettings])

  // Developer-tools state lives in the background: it owns the debugger
  // attachment and reports every change here.
  const [devToolsStatus, setDevToolsStatus] = useState<DevToolsStatus | null>(null)
  useEffect(() => api.onDevToolsStatus(setDevToolsStatus), [api])
  // When the allowance ends in the worker (its time ran out, or policy turned
  // it off), untick the form too: saving a stale tick would turn it back on.
  const devToolsWasEnabled = useRef(false)
  useEffect(() => {
    const enabled = devToolsStatus?.enabled === true
    if (devToolsWasEnabled.current && !enabled) {
      // Not a user edit: move the baseline too, so it does not read as unsaved.
      const untick = (current: PanelSettings | null): PanelSettings | null => (
        current === null || !current.allowDevTools ? current : { ...current, allowDevTools: false })
      setSettings(untick)
      setSettingsBaseline(untick)
    }
    devToolsWasEnabled.current = enabled
  }, [devToolsStatus])
  // Kill switch: the toolbar button and Ctrl+Shift+K stop the agent at once.
  const [killSwitchEngaged, setKillSwitchEngaged] = useState(false)
  useEffect(() => api.onKillSwitch(setKillSwitchEngaged), [api])

  // Pause / take over / resume: the background holds the next tool call.
  const [pauseState, setPauseState] = useState<AgentPauseState>({ mode: 'running', held: [] })
  useEffect(() => api.onPauseState(setPauseState), [api])
  // Stable handlers, so the memoized AgentControls skips unrelated renders.
  const pauseAfterStep = useCallback(() => { void api.pauseAgent('after-step').catch(() => {}) }, [api])
  const takeOver = useCallback(() => { void api.pauseAgent('take-over').catch(() => {}) }, [api])
  const resumeAgent = useCallback(() => { void api.resumeAgent().catch(() => {}) }, [api])
  const engageKillSwitch = useCallback(() => { setKillSwitchEngaged(true); void api.engageKillSwitch().catch(() => {}) }, [api])

  // Auto approve's state, for the taint banner's wording (the toggle reads it itself).
  const [autoApproveState, setAutoApproveState] = useState<AutoReviewState>({ offered: false, startOn: false, reviewer: false, sessions: {}, panel: [] })
  useEffect(() => api.onAutoReviewState(setAutoApproveState), [api])

  // Steps Auto approve's reviewer is checking right now ("Checking…" in the timeline, never a card).
  const [reviewingCalls, setReviewingCalls] = useState<ReadonlySet<string>>(() => new Set())
  useEffect(() => api.onAutoReviewing((reviewing) => {
    if (reviewing.toolCallId === undefined) return
    const callId = reviewing.toolCallId
    setReviewingCalls((current) => {
      if (reviewing.active === current.has(callId)) return current
      const next = new Set(current)
      if (reviewing.active) next.add(callId)
      else next.delete(callId)
      return next
    })
  }), [api])

  // Step decisions and durations come from the bridge's audit log.
  const auditRefreshRef = useRef<{ timer?: ReturnType<typeof setTimeout>; sessionId?: string }>({})
  function scheduleStepAudit(sessionId: string, delayMs = 250): void {
    const pending = auditRefreshRef.current
    if (pending.timer !== undefined) clearTimeout(pending.timer)
    pending.sessionId = sessionId
    pending.timer = setTimeout(() => {
      pending.timer = undefined
      void api.rpc<{ entries?: unknown }>(BRIDGE_AUDIT_EXPORT_METHOD, { sessionId }).then(async (exported) => {
        if (sessionRef.current !== sessionId) return
        const audit = auditByCall(exported?.entries)
        // What each call's element is called, as the extension recorded it when the call ran.
        const labels = await storedStepLabels()
        if (sessionRef.current !== sessionId) return
        setRows((prev) => applyStepLabels(applyStepAudit(prev, audit), audit, labels))
      }, () => { /* an older bridge without the audit log: no badges */ })
    }, delayMs)
  }

  const [auditExport, setAuditExport] = useState<{ busy: boolean; message?: string; error?: boolean }>({ busy: false })
  async function exportAuditLog(): Promise<void> {
    setAuditExport({ busy: true })
    const sessionId = sessionRef.current
    try {
      const exported = await api.rpc<{ entries?: unknown[]; verification?: { ok?: boolean } }>(
        BRIDGE_AUDIT_EXPORT_METHOD,
        sessionId === null ? {} : { sessionId },
      )
      downloadText(`dsh-browser-audit-${sessionId ?? 'unscoped'}-${new Date().toISOString().replace(/[:.]/g, '-')}.json`, JSON.stringify(exported, null, 2))
      setAuditExport({ busy: false, message: copy.audit.exported(exported?.entries?.length ?? 0, exported?.verification?.ok === true), error: exported?.verification?.ok !== true })
    } catch (cause) {
      setAuditExport({ busy: false, message: copy.audit.failed(cause instanceof Error ? cause.message : String(cause)), error: true })
    }
  }

  // Discovery state reported by the background. 'not-found' is terminal for the
  // current panel lease, so the status chip can say so instead of "Disconnected".
  const [discovery, setDiscovery] = useState<DiscoveryStatus>('idle')
  const [bridgeAddress, setBridgeAddress] = useState<string | null>(null)
  const [standing, setStanding] = useState<StandingStatus | null>(null)
  const [bridgeFailure, setBridgeFailure] = useState<BridgeFailure | null>(null)
  // Manual scan from the settings page: the only writer of this list.
  const [detecting, setDetecting] = useState(false)
  const [detected, setDetected] = useState<BridgeInstance[]>([])
  const [detectAttempted, setDetectAttempted] = useState(false)
  const [detectProgress, setDetectProgress] = useState<{ done: number; total: number } | null>(null)
  const [detectError, setDetectError] = useState<string | null>(null)

  useEffect(() => api.onDiscoveryProgress((progress) => {
    setDetectProgress({ done: progress.done, total: progress.total })
    setDetected(progress.instances)
  }), [api])

  const runDetection = async (): Promise<void> => {
    if (detecting) {
      await api.cancelDiscovery().catch(() => {})
      return
    }
    setDetecting(true)
    setDetectError(null)
    setDetected([])
    setDetectProgress(null)
    try {
      setDetected(await api.startDiscovery())
    } catch (cause) {
      // Cancellation is a user action, not an error worth showing.
      if (cause instanceof PanelRpcError && cause.code === 'cancelled') return
      setDetectError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setDetectAttempted(true)
      setDetecting(false)
      setDetectProgress(null)
    }
  }

  // Every connection restart (connection settings changed / reconnect after a drop) creates a new
  // session. Status messages are listened to one by one: React batches transient states such as
  // stopped/connecting into the same rendered frame, so render state cannot reliably observe
  // "the connection was reset"; it is therefore decided here per message.
  const [sessionEpoch, setSessionEpoch] = useState(0)
  const lastStateRef = useRef<BridgeState | null>(null)
  useEffect(() => {
    const offStatus = api.onStatus((next, nextCaps, nextDiscovery, nextAddress, nextFailure, nextStanding) => {
      setState(next)
      setStanding(nextStanding ?? null)
      setBridgeFailure(nextFailure ?? null)
      setCaps(nextCaps)
      setDiscovery(nextDiscovery)
      setBridgeAddress(nextAddress ?? null)
      const previous = lastStateRef.current
      lastStateRef.current = next
      if (previous !== null && next !== previous && next === 'stopped') {
        sessionTransitionRef.current += 1
        sessionInitializationRef.current = false
        sessionChangingRef.current = false
        sessionRef.current = null
        setResumeHint({ ready: false, sessionId: null })
        sessionRuntimeRef.current.clear()
        observationsRef.current.clear()
        assistantStreamsRef.current.clear()
        followSnapshotsRef.current.clear()
        pendingHistoriesRef.current.clear()
        streamRefreshRef.current.clear()
        stickConversationToBottom()
        setStreamRow(null)
        setRows([])
        setDraft((current) => ({ ...current, images: [] }))
        setImageLimits(null)
        setContinuable(false)
        setSessionModels(null)
        setModelSelecting(false)
        setShowModelPicker(false)
        setSessionTitle(null)
        setWorking(false)
        setStopping(false)
        setSessionChanging(false)
        setShowSessionPicker(false)
        setSessionPermissions(null)
        setPermissionBusy(false)
        setShowPermissionPicker(false)
        setPermissionConfirm(null)
        setPermissionError(null)
        setCommandDirectory(null)
        setSkillDirectory(null)
        setShowSlashMenu(false)
        setNotice(null)
        stoppingRef.current = false
        clearQuestions()
        setSessionEpoch((epoch) => epoch + 1)
      }
      if (previous !== null && next !== previous && next === 'connected' && sessionRef.current !== null) {
        // After a reconnect, re-establish the subscription and the history baseline of the current session.
        void resumeAfterReconnect(sessionRef.current)
        void refreshComposerDirectories(sessionRef.current)
      }
    })
    const offEvent = api.onEvent((frame) => { void onFrame(frame) })
    const offApproval = api.onApprovalRequest((request) => {
      updateApprovalQueue((current) => current.some((entry) => entry.id === request.id) ? current : [...current, request])
    })
    const offApprovalResolved = api.onApprovalResolved((id) => {
      updateApprovalQueue((current) => current.filter((request) => request.id !== id))
    })
    const offTabAffinity = api.onTabAffinity(setTabAffinity)
    const offSelection = api.onSelection(setSelection)
    // A side panel has no sender.tab, so it reports its own window; the
    // background answers with whatever that window already had selected.
    void Promise.resolve(chrome.windows.getCurrent())
      .then((window) => { if (window.id !== undefined) return api.registerWindow(window.id) })
      .catch(() => {})
    const offResumeHint = api.onSessionResumeHint((sessionId) => {
      setResumeHint({ ready: true, sessionId })
    })
    void api.requestStatus().catch((cause: unknown) => {
      setError(cause instanceof Error ? cause.message : String(cause))
    })
    return () => {
      offStatus(); offEvent(); offApproval(); offApprovalResolved()
      offTabAffinity(); offSelection(); offResumeHint()
    }
  }, [api])

  useEffect(() => {
    if (state === 'connected' && settings !== null && resumeHint.ready && sessionRef.current === null) {
      void initializeSession()
    }
  }, [state, sessionEpoch, settings, resumeHint])

  const queuedApproval = approvalQueue[0]
  useEffect(() => {
    const sessionId = approvalSessionToFocus(
      queuedApproval,
      sessionRef.current,
      sessionChangingRef.current,
      state === 'connected',
    )
    if (sessionId !== undefined && queuedApproval !== undefined) void focusApprovalSession(queuedApproval)
  }, [queuedApproval?.id, queuedApproval?.sessionId, sessionChanging, state])

  // Stick to the newest row only while the user is already near the bottom.
  useLayoutEffect(() => {
    if (!atBottomRef.current) return
    // Scroll before ResizeObserver measures new content, without intermediate
    // smooth-scroll events disabling follow while content keeps growing.
    const element = scrollRef.current
    if (element !== null) pinToBottom(element)
  }, [rows, streamRow, working])

  // Sibling chrome (the taint line, session picker, question card, errors,
  // attachments) resizes the scrollport without any scroll by the user: a
  // following thread stays at the newest content.
  useEffect(() => {
    if (showSettings) return
    const element = scrollRef.current
    if (element === null || typeof ResizeObserver === 'undefined') return
    syncScrollResize()
    const observer = new ResizeObserver(() => { syncScrollResize() })
    observer.observe(element)
    return () => observer.disconnect()
  }, [showSettings])

  // Only the user's own scrolling of the thread stops it following: a wheel,
  // touch, scrolling key or a drag of the thread's scrollbar.
  useEffect(() => {
    if (showSettings) return
    const element = scrollRef.current
    if (element === null) return
    const follow = followRef.current
    const onWheel = (event: WheelEvent): void => { follow.noteUserScroll(event.deltaY < 0 ? 'up' : event.deltaY > 0 ? 'down' : 'unknown') }
    const intent = (): void => { follow.noteUserScroll() }
    const onKey = (event: KeyboardEvent): void => { if (isScrollUpKey(event)) follow.noteUserScroll('up') }
    const onPointerDown = (event: PointerEvent): void => {
      // Only the scrollport itself (its scrollbar), not the rows inside it.
      if (event.target === element) follow.setDragging(true)
    }
    const onPointerUp = (): void => { follow.setDragging(false) }
    element.addEventListener('wheel', onWheel, { passive: true })
    element.addEventListener('touchmove', intent, { passive: true })
    element.addEventListener('keydown', onKey)
    element.addEventListener('pointerdown', onPointerDown)
    window.addEventListener('pointerup', onPointerUp)
    window.addEventListener('pointercancel', onPointerUp)
    return () => {
      element.removeEventListener('wheel', onWheel)
      element.removeEventListener('touchmove', intent)
      element.removeEventListener('keydown', onKey)
      element.removeEventListener('pointerdown', onPointerDown)
      window.removeEventListener('pointerup', onPointerUp)
      window.removeEventListener('pointercancel', onPointerUp)
    }
  }, [showSettings])

  useEffect(() => {
    if (!showModelPicker) return
    const onPointerDown = (event: PointerEvent): void => {
      const root = modelPickerRef.current
      if (root !== null && event.target instanceof Node && root.contains(event.target)) return
      setShowModelPicker(false)
    }
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') setShowModelPicker(false)
    }
    document.addEventListener('pointerdown', onPointerDown, true)
    document.addEventListener('keydown', onKeyDown, true)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true)
      document.removeEventListener('keydown', onKeyDown, true)
    }
  }, [showModelPicker])

  // The permission menu is a sibling overlay, so it owns its own dismissal.
  useEffect(() => {
    if (!showPermissionPicker) return
    const onPointerDown = (event: PointerEvent): void => {
      const root = permissionPickerRef.current
      if (root !== null && event.target instanceof Node && root.contains(event.target)) return
      setShowPermissionPicker(false)
    }
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') setShowPermissionPicker(false)
    }
    document.addEventListener('pointerdown', onPointerDown, true)
    document.addEventListener('keydown', onKeyDown, true)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true)
      document.removeEventListener('keydown', onKeyDown, true)
    }
  }, [showPermissionPicker])

  // The slash menu belongs to the composer: a pointer outside both closes it.
  useEffect(() => {
    if (!showSlashMenu) return
    const onPointerDown = (event: PointerEvent): void => {
      const menu = slashMenuRef.current
      if (menu !== null && event.target instanceof Node && menu.contains(event.target)) return
      if (event.target instanceof Element && event.target.closest('.composer-box') !== null) return
      setShowSlashMenu(false)
    }
    document.addEventListener('pointerdown', onPointerDown, true)
    return () => { document.removeEventListener('pointerdown', onPointerDown, true) }
  }, [showSlashMenu])

  function applyObservedSession(sessionId: string): void {
    if (sessionRef.current !== sessionId) return
    const observations = observationsRef.current
    const observed = observations.state(sessionId)
    if (observed !== undefined) {
      setWorking(observed.running)
      if (!observed.running) {
        stoppingRef.current = false
        setStopping(false)
      }
    }
    setImageLimits(parseImageAttachmentLimits(observations.value(sessionId, 'imageLimits')))
    setContinuable(observations.canContinue(sessionId))
  }

  /** Live frame handling: session events append rows; turn/end reconciles with history. */
  async function onFrame(frame: ServerFrame): Promise<void> {
    if (frame.t !== 'event') return
    if (frame.frame.method === 'session/state') {
      const { sessionId, ...observed } = frame.frame.payload as SessionState & { sessionId: string }
      if (!observationsRef.current.setState(sessionId, observed)) return
      sessionRuntimeRef.current.setRunning(sessionId, observed.running)
      applyObservedSession(sessionId)
      return
    }
    if (frame.frame.method === 'session/assistant-stream') {
      const payload = frame.frame.payload as {
        sessionId?: unknown; snapshotId?: unknown; frame?: unknown; history?: HistoryPage
      } | undefined
      if (typeof payload?.sessionId !== 'string' || typeof payload.frame !== 'object' || payload.frame === null) return
      const sessionId = payload.sessionId
      const stream = assistantStreamsRef.current.get(sessionId) ?? new AssistantStreamView()
      assistantStreamsRef.current.set(sessionId, stream)
      const value = payload.frame as { type?: unknown; baseline?: unknown }
      if (value.type === 'snapshot' && typeof payload.snapshotId === 'string') {
        followSnapshotsRef.current.set(sessionId, { id: payload.snapshotId, suffix: [] })
      }
      const update = value.type === 'snapshot' ? stream.replace(value.baseline) : stream.accept(value)
      if (sessionId !== sessionRef.current) return
      if (value.type === 'snapshot' && typeof payload.snapshotId === 'string') {
        const pending = pendingHistoriesRef.current.get(payload.snapshotId)
        // Only a matching pushed baseline may release a history response that
        // beat it through the RPC channel. Other pending cuts may belong to a
        // newer follower whose baseline is still queued behind this one.
        pendingHistoriesRef.current.delete(payload.snapshotId)
        const history = payload.history ?? pending?.history
        if (history !== undefined) applyHistory(sessionId, history)
      }
      setStreamRow(stream.row())
      if (update === 'rebaseline') await rebaselineStream(sessionId)
      return
    }
    const pendingQuestion = pendingQuestionFromFrame(frame.frame)
    if (pendingQuestion !== null) {
      sessionRuntimeRef.current.rememberQuestion(pendingQuestion)
      if (pendingQuestion.sessionId === sessionRef.current) {
        const wasEmpty = questionsRef.current.length === 0
        replaceQuestions(upsertPendingQuestion(questionsRef.current, pendingQuestion))
        if (wasEmpty) setError(null)
      }
      return
    }
    const resolvedQuestion = resolvedQuestionFromFrame(frame.frame)
    if (resolvedQuestion !== null) {
      removeQuestion(resolvedQuestion)
      return
    }
    if (frame.frame.method === 'session/projection'
      && typeof frame.frame.payload === 'object'
      && frame.frame.payload !== null) {
      const projection = frame.frame.payload as {
        sessionId: string
        changes: ProjectionChange[]
        seq: number
      }
      observationsRef.current.change(projection.sessionId, projection.seq, projection.changes)
      applyObservedSession(projection.sessionId)
      if (projection.sessionId === sessionRef.current) {
        if (projection.changes.some(change => change.key === 'modelSelection')) {
          await refreshSessionModels(projection.sessionId)
        }
        if (projection.changes.some(change => change.key === 'permissions')) {
          await refreshSessionPermissions(projection.sessionId)
        }
      }
      return
    }
    const payload = frame.frame.payload as { sessionId?: string; event?: SessionEventView } | undefined
    if (payload?.sessionId === undefined || payload.event === undefined) return
    const followed = followSnapshotsRef.current.get(payload.sessionId)
    if (followed !== undefined && !followed.applied && !followed.overflow) {
      if (followed.suffix.length < 2048) followed.suffix.push(payload.event)
      else {
        followed.overflow = true
        followed.suffix = []
        void rebaselineStream(payload.sessionId)
      }
    }
    const stream = assistantStreamsRef.current.get(payload.sessionId)
    if (stream?.settle(payload.event) && payload.sessionId === sessionRef.current) setStreamRow(stream.row())
    const nextTitle = sessionTitleFromEvent(payload.event)
    if (nextTitle !== undefined && payload.sessionId === sessionRef.current) {
      setSessionTitle(nextTitle)
      return
    }
    if (payload.event.type === 'turn/start') {
      if (payload.sessionId !== sessionRef.current) return
      stoppingRef.current = false
      setStopping(false)
      return
    }
    if (payload.event.type === 'turn/end') {
      sessionRuntimeRef.current.clearQuestions(payload.sessionId)
      if (payload.sessionId !== sessionRef.current) return
      stoppingRef.current = false
      setStopping(false)
      clearQuestions()
      await refreshHistory(payload.sessionId)
      return
    }
    if (payload.sessionId !== sessionRef.current) return
    const row = rowFromEvent(payload.event)
    if (row !== null) {
      setRows((prev) => appendLiveRow(prev, row.kind, row.text, nextSeq(), row.images))
      return
    }
    if (payload.event.type === 'tool/call') {
      const seq = nextSeq()
      const step = stepFromCall(payload.event, `live-${seq}`, locale)
      setRows((prev) => appendToolStep(prev, step, seq))
      // A step that waits on a card (or runs long) is named once the call is dispatched.
      scheduleStepAudit(payload.sessionId, 500)
      return
    }
    if (payload.event.type === 'tool/result') {
      // Complete the matching step (matched by callId), then fill in the approval outcome and duration from the audit log.
      const result = resultFromEvent(payload.event)
      setRows((prev) => completeToolStep(prev, result, nextSeq()))
      scheduleStepAudit(payload.sessionId)
      return
    }
  }

  async function answerQuestion(target: PendingQuestion, answers: QuestionAnswer[]): Promise<void> {
    if (hasPendingQuestion(questionSubmissionsRef.current, target)
      || !hasPendingQuestion(questionsRef.current, target)) return
    setQuestionBusy(target, true)
    setError(null)
    try {
      const receipt = await api.respond(target.rpcId, {
        ok: true,
        value: { sessionId: target.sessionId, answer: { answers } },
      })
      settleQuestionReceipt(target, receipt)
    } catch (cause) {
      if (hasPendingQuestion(questionsRef.current, target)) {
        setError(cause instanceof Error ? cause.message : String(cause))
      }
      setQuestionBusy(target, false)
    }
  }

  async function dismissQuestion(target: PendingQuestion): Promise<void> {
    if (hasPendingQuestion(questionSubmissionsRef.current, target)
      || !hasPendingQuestion(questionsRef.current, target)) return
    setQuestionBusy(target, true)
    setError(null)
    try {
      const receipt = await api.respond(target.rpcId, {
        ok: false,
        error: { code: 'cancelled', message: 'the user dismissed this question request', details: {} },
      })
      settleQuestionReceipt(target, receipt)
    } catch (cause) {
      if (hasPendingQuestion(questionsRef.current, target)) {
        setError(cause instanceof Error ? cause.message : String(cause))
      }
      setQuestionBusy(target, false)
    }
  }

  function settleQuestionReceipt(target: PendingQuestion, receipt: unknown): void {
    const disposition = questionReceiptDisposition(receipt)
    if (disposition === 'accepted') {
      removeQuestion(target)
      return
    }
    if (disposition === 'not-pending') {
      setError(copy.question.alreadyAnswered)
      removeQuestion(target)
      return
    }
    setError(copy.question.answerRejected)
    setQuestionBusy(target, false)
  }

  async function readHistory(id: string): Promise<HistoryPage> {
    return api.rpc<HistoryPage>('session.history', { sessionId: id })
  }

  async function rebaselineStream(sessionId: string): Promise<void> {
    if (sessionRef.current !== sessionId || streamRefreshRef.current.has(sessionId)) return
    streamRefreshRef.current.add(sessionId)
    try { await refreshHistory(sessionId) } finally { streamRefreshRef.current.delete(sessionId) }
  }

  function applyHistory(id: string, history: HistoryPage): void {
    if (sessionRef.current !== id) return
    const followed = followSnapshotsRef.current.get(id)
    // The same baseline may arrive through an event first and then be returned by the RPC; publish it only once to keep what was appended live.
    if (history.snapshotId !== undefined && followed?.id === history.snapshotId && followed.applied) return
    // A newer history request may have replaced this follower while the RPC
    // response was travelling. Its older cut cannot replace the current view.
    if (history.snapshotId !== undefined && followed !== undefined && followed.id !== history.snapshotId) {
      pendingHistoriesRef.current.set(history.snapshotId, { sessionId: id, history })
      // Bound retired RPC responses that will never receive another baseline.
      if (pendingHistoriesRef.current.size > 32) {
        const oldest = pendingHistoriesRef.current.keys().next().value
        if (oldest !== undefined) pendingHistoriesRef.current.delete(oldest)
      }
      return
    }
    const events = history.events.map((entry) => entry.event)
    if (history.snapshotId !== undefined && followed?.id === history.snapshotId) {
      if (followed.overflow) {
        void rebaselineStream(id)
        return
      }
      events.push(...followed.suffix)
      followed.applied = true
      followed.suffix = []
    }
    observationsRef.current.baseline(id, history.projections ?? { asOfSeq: -1, values: {} })
    applyObservedSession(id)
    void refreshSessionModels(id)
    void refreshSessionPermissions(id)
    const historyTitle = latestSessionTitle(events)
    if (historyTitle !== undefined) setSessionTitle(historyTitle)
    // Laid over what is shown: rows are updated in place, not remounted (no blink, open details and thumbnails kept).
    const reloaded = mergeHistoryRows(events, nextSeq, locale)
    setRows((shown) => reconcileRows(shown, reloaded))
    scheduleStepAudit(id, 0)
    // Only the baseline correlated with this history may have a newer live
    // suffix. A view left by a previous follower is stale, even when revisiting
    // the same session; absent stream state authoritatively clears that view.
    let stream = assistantStreamsRef.current.get(id)
    const hasMatchingBaseline = history.snapshotId !== undefined && followed?.id === history.snapshotId
    if (!hasMatchingBaseline || stream === undefined) {
      stream = new AssistantStreamView()
      if (history.assistantStream !== undefined) stream.replace(history.assistantStream)
      assistantStreamsRef.current.set(id, stream)
    }
    setStreamRow(stream.row())
  }

  async function refreshHistory(requestedId: string | null = sessionRef.current): Promise<void> {
    const id = requestedId
    if (id === null) return
    try {
      applyHistory(id, await readHistory(id))
    } catch (cause) {
      if (sessionRef.current === id) setError(cause instanceof Error ? cause.message : String(cause))
    }
  }

  /**
   * After a reconnect (possibly to a DSH that was restarted meanwhile): the
   * same conversation when DSH still has it. When it answers that it does
   * not, say so and start a new one, instead of leaving the old transcript
   * over a conversation that no longer exists.
   */
  async function resumeAfterReconnect(id: string): Promise<void> {
    let history: HistoryPage
    try {
      history = await readHistory(id)
    } catch (cause) {
      if (sessionRef.current !== id) return
      if (!isSessionGone(cause) || sessionChangingRef.current) {
        setError(cause instanceof Error ? cause.message : String(cause))
        return
      }
      const transition = beginSessionTransition()
      try {
        sessionRef.current = null
        setSessionTitle(null)
        setSessionModels(null)
        setShowModelPicker(false)
        prepareSessionSwitch(false)
        await createSession(transition)
        if (sessionTransitionRef.current === transition) setNotice(copy.app.conversationGone)
      } catch (failure) {
        if (sessionTransitionRef.current === transition) {
          setError(failure instanceof Error ? failure.message : String(failure))
        }
      } finally {
        finishSessionTransition(transition)
      }
      return
    }
    applyHistory(id, history)
  }

  async function createSession(transition: number): Promise<void> {
    const created = await api.rpc<{ sessionId: string }>('session.create', {})
    if (sessionTransitionRef.current !== transition) return
    sessionRef.current = created.sessionId
    await api.setActiveSession(created.sessionId, true)
    setSessionTitle(null)
    sessionRuntimeRef.current.seedRunning(created.sessionId, false)
    applyHistory(created.sessionId, await readHistory(created.sessionId))
    await refreshComposerDirectories(created.sessionId)
  }

  /** Pull the advisory model directory for the active session into the composer menu. */
  async function refreshSessionModels(sessionId: string | null = sessionRef.current): Promise<void> {
    const request = ++modelRequestRef.current
    if (sessionId === null) {
      setSessionModels(null)
      setShowModelPicker(false)
      return
    }
    const fromSettings = await loadModelDirectoryFromSettings().catch(() => null)
    try {
      const result = await api.rpc<{
        current?: { provider: string; model: string; reasoningEffort?: string }
        routable?: boolean
        groups?: Array<{
          id: string
          name: string
          models: Array<{ id: string; name: string; reasoning?: { efforts?: Array<{ id?: unknown; name?: unknown }> } }>
        }>
      }>('session.models', { sessionId })
      if (sessionRef.current !== sessionId || request !== modelRequestRef.current) return
      const sessionOptions = (result.groups ?? []).flatMap((group) => group.models.map((model) => ({
        provider: group.id,
        providerName: group.name,
        id: model.id,
        name: model.name,
        efforts: parseReasoningEfforts(model.reasoning?.efforts),
      })))
      const options = sessionOptions.length > 0 ? sessionOptions : (fromSettings?.options ?? [])
      setSessionModels({
        current: result.current
          ?? fromSettings?.current
          ?? (options[0] === undefined
            ? null
            : { provider: options[0].provider, model: options[0].id }),
        routable: result.routable ?? fromSettings?.routable ?? null,
        options,
      })
    } catch (cause) {
      if (sessionRef.current !== sessionId || request !== modelRequestRef.current) return
      // Host-wide settings still list configured relays before a session exists.
      // An empty fallback is reported instead of a silently grey chip.
      setSessionModels(fromSettings === null
        ? {
          current: null,
          options: [],
          routable: false,
          error: cause instanceof Error ? cause.message : String(cause),
        }
        : { ...fromSettings, error: describeCatalogFailure(cause) })
    }
  }

  /** Refresh every composer-side directory for one Session in one pass. */
  async function refreshComposerDirectories(sessionId: string | null = sessionRef.current): Promise<void> {
    await Promise.all([
      refreshSessionModels(sessionId),
      refreshSessionPermissions(sessionId),
      refreshComposerCatalogs(sessionId),
    ])
  }

  /** Read the declared reasoning efforts out of one model catalog entry. */
  function parseReasoningEfforts(value: unknown): Array<{ id: string; name: string }> {
    if (!Array.isArray(value)) return []
    const efforts: Array<{ id: string; name: string }> = []
    for (const entry of value) {
      if (typeof entry !== 'object' || entry === null) continue
      const id = typeof (entry as { id?: unknown }).id === 'string' ? (entry as { id: string }).id.trim() : ''
      const name = typeof (entry as { name?: unknown }).name === 'string'
        ? (entry as { name: string }).name.trim()
        : id
      if (id !== '') efforts.push({ id, name: name === '' ? id : name })
    }
    return efforts
  }

  /** Build a composer directory from saved llm-pi-ai routes (works without a Host session). */
  async function loadModelDirectoryFromSettings(): Promise<SessionModelDirectory | null> {
    const described = await api.rpc<{
      namespaces?: Array<{ ns: string; value?: Record<string, unknown> }>
    }>('settings.describe', {})
    const providers = (described.namespaces?.find((candidate) => candidate.ns === 'llm-pi-ai')
      ?.value?.providers ?? {}) as Record<string, {
      displayName?: string
      models?: Array<{ id: string; name?: string; reasoning?: { efforts?: unknown } }>
    }>
    const defaults = (described.namespaces?.find((candidate) => candidate.ns === 'agent-default-model')
      ?.value ?? {}) as { provider?: unknown; model?: unknown; reasoningEffort?: unknown }
    const options = Object.entries(providers).flatMap(([provider, route]) => (
      (route.models ?? []).map((model) => ({
        provider,
        providerName: typeof route.displayName === 'string' && route.displayName !== ''
          ? route.displayName
          : provider,
        id: model.id,
        name: typeof model.name === 'string' && model.name !== '' ? model.name : model.id,
        efforts: parseReasoningEfforts(model.reasoning?.efforts),
      }))
    )).filter((option) => option.id !== '')
    if (options.length === 0) return { current: null, options: [], routable: false }
    const defaultProvider = typeof defaults.provider === 'string' ? defaults.provider : ''
    const defaultModel = typeof defaults.model === 'string' ? defaults.model : ''
    const matched = options.find((option) => (
      option.provider === defaultProvider && option.id === defaultModel
    )) ?? options[0]!
    return {
      current: {
        provider: matched.provider,
        model: matched.id,
        ...(typeof defaults.reasoningEffort === 'string' && defaults.reasoningEffort !== ''
          ? { reasoningEffort: defaults.reasoningEffort }
          : {}),
      },
      options,
      routable: true,
    }
  }

  /** Switch the next assembled turn onto the chosen provider/model. */
  async function selectSessionModel(option: SessionModelOption): Promise<void> {
    const sessionId = sessionRef.current
    // A selection only shapes the NEXT assembled turn, so a running turn (or an
    // in-flight prompt) never blocks it — matching the Web GUI model picker.
    if (sessionId === null || modelSelecting) return
    setShowModelPicker(false)
    if (sessionModels?.current?.provider === option.provider
      && sessionModels.current.model === option.id) return
    setModelSelecting(true)
    setError(null)
    try {
      const result = await api.rpc<{
        selected: { provider: string; model: string; reasoningEffort?: string }
      }>('session.selectModel', {
        sessionId,
        provider: option.provider,
        model: option.id,
        // Keep the effort the user already chose when it applies to the new model.
        ...(option.efforts.some((effort) => effort.id === sessionModels?.current?.reasoningEffort)
          ? { reasoningEffort: sessionModels?.current?.reasoningEffort }
          : {}),
      })
      if (sessionRef.current !== sessionId) return
      setSessionModels((current) => current === null
        ? {
          current: result.selected,
          routable: true,
          options: [option],
        }
        : {
          ...current,
          current: result.selected,
          routable: true,
        })
    } catch (cause) {
      if (sessionRef.current === sessionId) {
        setError(cause instanceof Error ? cause.message : String(cause))
      }
    } finally {
      setModelSelecting(false)
    }
  }

  /** Pull the Session's permission directory (catalog plus its current preset). */
  async function refreshSessionPermissions(sessionId: string | null = sessionRef.current): Promise<void> {
    const request = ++permissionRequestRef.current
    if (sessionId === null) {
      setSessionPermissions(null)
      setShowPermissionPicker(false)
      return
    }
    try {
      const result = await api.rpc<unknown>('session.permissions', { sessionId })
      if (sessionRef.current !== sessionId || request !== permissionRequestRef.current) return
      const parsed = parseSessionPermissions(result)
      setSessionPermissions(parsed)
      if (parsed === null) setPermissionError(copy.app.permissionUnavailable)
    } catch (cause) {
      if (sessionRef.current !== sessionId || request !== permissionRequestRef.current) return
      setSessionPermissions(null)
      setPermissionError(isUnavailableMethod(cause) ? copy.app.permissionUnavailable : describeCatalogFailure(cause))
    }
  }

  /**
   * Pull the Host command and skill directories for the composer's `/` menu.
   * A provisional Session answers empty with `provisional: true`; the panel
   * then keeps the last real directory and says when it becomes authoritative.
   */
  async function refreshComposerCatalogs(sessionId: string | null = sessionRef.current, passive = true): Promise<void> {
    if (sessionId === null) {
      setCommandDirectory(null)
      setSkillDirectory(null)
      setShowSlashMenu(false)
      return
    }
    const [commands, skills] = await Promise.all([
      api.rpc<unknown>('commands.list', { sessionId, passive }).catch((cause: unknown) => cause),
      api.rpc<unknown>('skills.list', { sessionId }).catch((cause: unknown) => cause),
    ])
    if (sessionRef.current !== sessionId) return
    const commandDirectory = commands instanceof Error ? null : parseCommandDirectory(commands)
    const skillDirectory = skills instanceof Error ? null : parseSkillDirectory(skills)
    if (commandDirectory !== null) setCommandDirectory(commandDirectory)
    if (skillDirectory !== null) setSkillDirectory(skillDirectory)
    if (commandDirectory !== null && !commandDirectory.provisional) {
      composerCatalogsRef.current = { ...composerCatalogsRef.current, commands: commandDirectory.commands }
    }
    if (skillDirectory !== null && !skillDirectory.provisional) {
      composerCatalogsRef.current = { ...composerCatalogsRef.current, skills: skillDirectory.skills }
    }
  }

  /** Switch the Session's permission preset, confirming the risky ones first. */
  async function applyPermissionPreset(preset: string): Promise<void> {
    const sessionId = sessionRef.current
    if (sessionId === null || permissionBusy) return
    setShowPermissionPicker(false)
    setPermissionConfirm(null)
    setPermissionBusy(true)
    setPermissionError(null)
    setNotice(null)
    try {
      const result = await api.rpc<{ result?: { kind?: string; text?: string } }>('session.setPermission', {
        sessionId,
        preset,
      })
      if (sessionRef.current !== sessionId) return
      if (result?.result?.kind === 'error') {
        setPermissionError(copy.app.permissionSwitchFailed(result.result.text ?? preset))
        return
      }
      await refreshSessionPermissions(sessionId)
    } catch (cause) {
      if (sessionRef.current !== sessionId) return
      if (isHostSessionRefusal(cause)) {
        noteHostSession(sessionId)
        return
      }
      setPermissionError(copy.app.permissionSwitchFailed(describeCatalogFailure(cause)))
    } finally {
      setPermissionBusy(false)
    }
  }

  /** Open the confirmation for a risky preset, or switch directly. */
  function requestPermissionPreset(preset: string, label: string): void {
    if (!isSelectablePreset(preset) || permissionBusy) return
    if (sessionPermissions?.current === preset) {
      setShowPermissionPicker(false)
      return
    }
    if (requiresRiskConfirmation(preset)) {
      setShowPermissionPicker(false)
      setPermissionConfirm({ preset, label })
      return
    }
    void applyPermissionPreset(preset)
  }

  /** Run one Host command line; command output never becomes a model message. */
  async function runCommandLine(line: string): Promise<boolean> {
    const sessionId = sessionRef.current
    if (sessionId === null) return false
    setNotice(null)
    setError(null)
    try {
      const result = await api.rpc<{ result?: { kind?: string; text?: string } }>('commands.execute', {
        sessionId,
        line,
      })
      if (sessionRef.current !== sessionId) return true
      const failure = result?.result?.kind === 'error' ? result.result.text : undefined
      if (failure !== undefined) setError(copy.app.commandFailed(failure))
      else setNotice(result?.result?.text ?? copy.app.commandSucceeded)
      // A permission line changed the Session's knobs; keep the chip honest.
      void refreshSessionPermissions(sessionId)
      return true
    } catch (cause) {
      if (sessionRef.current !== sessionId) return true
      const reason = describeCatalogFailure(cause)
      setError(isProvisionalFailure(cause) ? copy.app.commandProvisional : copy.app.commandFailed(reason))
      return false
    }
  }

  /** Move the next assembled turn onto a different reasoning effort. */
  async function selectReasoningEffort(option: SessionModelOption, reasoningEffort: string | undefined): Promise<void> {
    const sessionId = sessionRef.current
    if (sessionId === null || modelSelecting) return
    setShowModelPicker(false)
    setModelSelecting(true)
    setError(null)
    try {
      const result = await api.rpc<{
        selected: { provider: string; model: string; reasoningEffort?: string }
      }>('session.selectModel', {
        sessionId,
        provider: option.provider,
        model: option.id,
        ...(reasoningEffort === undefined ? {} : { reasoningEffort }),
      })
      if (sessionRef.current !== sessionId) return
      setSessionModels((current) => current === null
        ? { current: result.selected, routable: true, options: [option] }
        : { ...current, current: result.selected, routable: true })
    } catch (cause) {
      if (sessionRef.current === sessionId) setError(describeCatalogFailure(cause))
    } finally {
      setModelSelecting(false)
    }
  }

  /** Load the raw host index plus workspace archive state once. */
  async function loadSessionCatalog(): Promise<{
    items: SessionPickerEntry[]
    archived: Set<string>
  }> {
    const [listed, workspaces] = await Promise.all([
      api.rpc<{ items: SessionPickerEntry[] }>('session.list', {}),
      api.rpc<{ archivedSessionIds?: string[] }>('workspace.list', {}).catch(() => ({ archivedSessionIds: [] as string[] })),
    ])
    const archived = new Set(workspaces.archivedSessionIds ?? [])
    for (const entry of listed.items ?? []) {
      sessionRuntimeRef.current.seedRunning(entry.sessionId, entry.running)
    }
    return { items: listed.items ?? [], archived }
  }

  /** Filter the raw catalog for the manual history picker. */
  async function loadVisibleSessions(): Promise<SessionPickerEntry[]> {
    const { items, archived } = await loadSessionCatalog()
    return resumableSessions(items).filter((entry) => !archived.has(entry.sessionId))
  }

  /** Restore only the exact current-page conversation, otherwise create a chat. */
  async function initializeSession(): Promise<void> {
    if (sessionInitializationRef.current || sessionChangingRef.current || sessionRef.current !== null) return
    sessionInitializationRef.current = true
    const transition = beginSessionTransition()
    try {
      const hinted = settings?.autoResumeSession === true ? resumeHint.sessionId : null
      if (hinted !== null && hinted.trim() !== '') {
        try {
          const { items, archived } = await loadSessionCatalog()
          // A contextual hint may identify a live provisional/blank session,
          // which is intentionally hidden only from the manual history picker.
          const entry = archived.has(hinted)
            ? undefined
            : items.find((candidate) => candidate.sessionId === hinted && candidate.origin !== 'subagent')
          if (entry !== undefined) {
            const history = await readHistory(hinted)
            if (sessionTransitionRef.current !== transition) return
            const runtime = sessionRuntimeRef.current.snapshot(hinted, entry.running)
            // A highlight captured while startup history is loading belongs to
            // the still-open page, so automatic restoration must not erase it.
            prepareSessionSwitch(runtime.running, runtime.questions, true)
            sessionRef.current = hinted
            await api.setActiveSession(hinted)
            setSessionTitle(projectedSessionTitle(entry) ?? sessionDisplayTitle(entry))
            applyHistory(hinted, history)
            await refreshComposerDirectories(hinted)
            return
          }
        } catch {
          // Missing, archived, or unreadable contextual sessions start fresh.
        }
      }
      await createSession(transition)
    } catch (cause) {
      if (sessionTransitionRef.current === transition) {
        setError(cause instanceof Error ? cause.message : String(cause))
      }
    } finally {
      sessionInitializationRef.current = false
      finishSessionTransition(transition)
    }
  }

  /** Open the session history picker: fetch the persisted session list (empty sessions filtered out) to resume from. */
  async function openSessionPicker(): Promise<void> {
    if (showSessionPicker) {
      setShowSessionPicker(false)
      return
    }
    if (state !== 'connected' || sessionSwitchBlocked || sessionChangingRef.current) return
    setShowSessionPicker(true)
    setLoadingSessions(true)
    try {
      const items = await loadVisibleSessions()
      const current = items.find((entry) => entry.sessionId === sessionRef.current)
      const currentTitle = current === undefined ? undefined : projectedSessionTitle(current)
      if (currentTitle !== undefined) setSessionTitle(currentTitle)
      setSessionList(items)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setLoadingSessions(false)
    }
  }

  /** Resume a past session: switch the current session and load its history. */
  async function resumeSession(entry: SessionPickerEntry): Promise<void> {
    if (sessionSwitchBlocked || sessionChangingRef.current) return
    const transition = beginSessionTransition()
    try {
      await api.setActiveSession(entry.sessionId)
      if (sessionTransitionRef.current !== transition) return
      const runtime = sessionRuntimeRef.current.snapshot(entry.sessionId, entry.running)
      prepareSessionSwitch(runtime.running, runtime.questions)
      sessionRef.current = entry.sessionId
      setSessionTitle(projectedSessionTitle(entry) ?? sessionDisplayTitle(entry))
      await refreshHistory(entry.sessionId)
      await refreshComposerDirectories(entry.sessionId)
    } catch (cause) {
      if (sessionTransitionRef.current === transition) {
        setError(cause instanceof Error ? cause.message : String(cause))
      }
    } finally {
      finishSessionTransition(transition)
    }
  }

  /** Delete a past session: the bridge archives and purges it under the storage lock; when refused, the retry entry stays. */
  async function deleteSession(entry: SessionPickerEntry): Promise<void> {
    if (entry.running || sessionSwitchBlocked || sessionChangingRef.current) return
    const title = projectedSessionTitle(entry) ?? sessionDisplayTitle(entry)
    if (!window.confirm(copy.app.deleteSessionConfirm(title))) return
    try {
      await api.rpc(BRIDGE_SESSION_PURGE_METHOD, { sessionId: entry.sessionId })
      setSessionList((prev) => prev.filter((item) => item.sessionId !== entry.sessionId))
      if (sessionRef.current === entry.sessionId) {
        setShowSessionPicker(false)
        await startNewSession()
      }
    } catch (cause) {
      setError(copy.app.deleteSessionFailed(cause instanceof Error ? cause.message : String(cause)))
    }
  }

  /** Load the session that owns an approval before exposing its decision UI. */
  async function focusApprovalSession(request: ApprovalRequest): Promise<void> {
    const sessionId = request.sessionId
    // An MCP client's session has no conversation to open in the panel.
    if (sessionId === undefined || request.requester !== undefined || request.machine !== undefined || request.devLoopFor !== undefined || isExternalSessionId(sessionId)
      || sessionChangingRef.current || sessionRef.current === sessionId) return
    const transition = beginSessionTransition()
    let history: HistoryPage | undefined
    let historyError: unknown
    try {
      try {
        history = await readHistory(sessionId)
      } catch (cause) {
        historyError = cause
      }
      if (sessionTransitionRef.current !== transition
        || !approvalQueueRef.current.some((entry) => entry.id === request.id)) return
      const runtime = sessionRuntimeRef.current.snapshot(sessionId)
      prepareSessionSwitch(runtime.running, runtime.questions)
      sessionRef.current = sessionId
      await api.setActiveSession(sessionId)
      setSessionTitle(sessionId)
      if (history !== undefined) applyHistory(sessionId, history)
      else setError(historyError instanceof Error ? historyError.message : String(historyError))
      await refreshComposerDirectories(sessionId)
    } finally {
      finishSessionTransition(transition)
    }
  }

  /** New session: once created, session.active(isNew) binds it to the current tab. */
  async function startNewSession(): Promise<void> {
    if (sessionSwitchBlocked || sessionChangingRef.current) return
    const transition = beginSessionTransition()
    try {
      sessionRef.current = null
      setSessionTitle(null)
      setSessionModels(null)
      setShowModelPicker(false)
      prepareSessionSwitch(false)
      await createSession(transition)
    } catch (cause) {
      if (sessionTransitionRef.current === transition) {
        setError(cause instanceof Error ? cause.message : String(cause))
      }
    } finally {
      finishSessionTransition(transition)
    }
  }

  function beginSessionTransition(): number {
    sessionChangingRef.current = true
    setSessionChanging(true)
    sessionTransitionRef.current += 1
    return sessionTransitionRef.current
  }

  function finishSessionTransition(transition: number): void {
    if (sessionTransitionRef.current !== transition) return
    sessionChangingRef.current = false
    setSessionChanging(false)
  }

  /** Drop the attached quote here and in every other open panel. */
  function dismissSelection(): void {
    const dismissed = selection
    setSelection(null)
    if (dismissed !== null) void api.clearSelection(dismissed).catch(() => {})
  }

  function prepareSessionSwitch(
    nextWorking: boolean,
    nextQuestions: PendingQuestion[] = [],
    preserveSelection = false,
  ): void {
    stickConversationToBottom()
    setRows([])
    setStreamRow(null)
    setDraft(emptyComposerDraft())
    if (!preserveSelection) {
      setSelection(null)
      // An explicit conversation switch abandons whatever attachment is
      // current when the background processes it, rather than a stale render.
      void api.clearSelection().catch(() => {})
    }
    setImageLimits(null)
    setContinuable(false)
    setWorking(nextWorking)
    setStopping(false)
    stoppingRef.current = false
    replaceQuestions(nextQuestions)
    questionSubmissionsRef.current = []
    setQuestionSubmissions([])
    setError(null)
    setShowSessionPicker(false)
  }

  async function addImageFiles(files: readonly File[]): Promise<void> {
    const limits = imageLimits
    const sessionId = sessionRef.current
    if (files.length === 0 || limits === null || sessionId === null
      || !canAcceptImageSelection(addingImagesRef.current, sendingRef.current)) return
    addingImagesRef.current = true
    setAddingImages(true)
    setError(null)
    const existing = draftImages
    try {
      const prepared = await prepareImageFiles(files, existing, limits)
      if (sessionRef.current === sessionId) {
        setDraft((current) => ({ ...current, images: [...current.images, ...prepared] }))
      }
    } catch (cause) {
      if (sessionRef.current === sessionId) setError(imageErrorMessage(cause, copy, limits))
    } finally {
      addingImagesRef.current = false
      setAddingImages(false)
    }
  }

  /** Accept one `/` menu row: run a local action or insert its exact text. */
  function pickSlashEntry(entry: SlashEntry): void {
    setShowSlashMenu(false)
    setSlashIndex(0)
    setError(null)
    setNotice(null)
    if (entry.kind === 'local') {
      setDraft(emptyComposerDraft())
      if (entry.action === 'model') setShowModelPicker(true)
      return
    }
    // Inserting (rather than executing) keeps the row's own input editable.
    setDraft((current) => ({ ...current, text: entry.insert }))
  }

  /** Same arbitration as Enter: run the highlighted row, or submit the draft. */
  function acceptSlashMenu(): void {
    const picked = slashRows[slashActiveIndex]
    if (picked === undefined) return
    pickSlashEntry(picked)
  }

  /** Directories the composer resolves one submitted line against. */
  function composerLineCatalogs(): ComposerCatalogs {
    const cached = composerCatalogsRef.current
    return {
      // A provisional Session answers empty; the last real directory is a
      // better guess than dropping the user's command on the floor.
      commands: commandDirectory !== null && commandDirectory.commands.length > 0
        ? commandDirectory.commands
        : cached.commands,
      skills: skillDirectory !== null && skillDirectory.skills.length > 0
        ? skillDirectory.skills
        : cached.skills,
      local: localSlashEntries(copy),
    }
  }

  async function send(textOverride?: string): Promise<void> {
    const submitted = textOverride ?? input
    const text = submitted.trim()
    const submittedImages = textOverride === undefined ? draftImages : []
    // A quick-start prompt asks about the whole page, not about a quote.
    const submittedSelection = textOverride === undefined ? selection : null
    const id = sessionRef.current
    // The busy state is asynchronous: consecutive Enter presses could all pass the state check, so a ref is used as a synchronous lock.
    if ((text === '' && submittedImages.length === 0 && submittedSelection === null)
      || busy || addingImagesRef.current || sendingRef.current || sessionChangingRef.current || id === null) return

    // A line starting with `/` is a command or a skill, never an ordinary
    // prompt: the Host adapter would reject an unknown one anyway, so the panel
    // refuses it here and keeps the draft instead of sending something else.
    const resolution = resolveComposerLine(submitted, composerLineCatalogs())
    if (resolution.kind === 'unknown-command') {
      setError(copy.app.unknownCommand(resolution.name))
      return
    }
    if (resolution.kind === 'local') {
      setDraft(emptyComposerDraft())
      setShowSlashMenu(false)
      if (resolution.name === 'model') setShowModelPicker(true)
      return
    }
    if (resolution.kind === 'command') {
      if (submittedImages.length > 0 || submittedSelection !== null) {
        setError(copy.app.commandAttachmentsUnsupported)
        return
      }
      sendingRef.current = true
      setDraft(emptyComposerDraft())
      setShowSlashMenu(false)
      try {
        await runCommandLine(resolution.line)
      } finally {
        sendingRef.current = false
      }
      return
    }
    sendingRef.current = true
    const submittedDraft: ComposerDraft<DraftImage> = { text, images: submittedImages }
    if (textOverride === undefined) {
      setDraft(emptyComposerDraft())
    }
    setBusy(true)
    setWorking(true)
    setError(null)
    // No optimistic row is rendered: the live user/message event echoes it immediately, which avoids two rows for the same message.
    try {
      const clientTimeZone = browserTimeZone()
      await api.rpc('session.prompt', {
        sessionId: id,
        mode: 'queue',
        content: promptContent(
          submittedSelection === null ? text : selectionPromptText(submittedSelection, text),
          submittedImages,
        ),
        ...(clientTimeZone === undefined ? {} : { clientTimeZone }),
      })
      // Deferred sessions materialize on the first prompt; refresh so chips appear.
      void refreshComposerDirectories(id)
      if (submittedSelection !== null) {
        // Keep the background authoritative while the prompt is in flight.
        // Conditional clearing cannot consume a newer highlight captured in
        // the meantime, and its broadcast updates every panel together.
        void api.clearSelection(submittedSelection).then(() => {
          setSelection((current) => current?.capturedAt === submittedSelection.capturedAt ? null : current)
        }).catch(() => {})
      }
    } catch (cause) {
      if (sessionRef.current === id && isHostSessionRefusal(cause)) {
        noteHostSession(id)
        setWorking(false)
        if (textOverride === undefined) setDraft((current) => restoreSubmittedDraft(current, submittedDraft))
      } else if (sessionRef.current === id) {
        setError(imageErrorMessage(cause, copy, imageLimits ?? undefined))
        setWorking(false)
        if (textOverride === undefined) {
          setDraft((current) => restoreSubmittedDraft(current, submittedDraft))
        }
      }
    } finally {
      setBusy(false)
      sendingRef.current = false
    }
  }

  async function continueGeneration(): Promise<void> {
    const id = sessionRef.current
    if (id === null || sendingRef.current || sessionChangingRef.current
      || !observationsRef.current.canContinue(id)) return
    sendingRef.current = true
    setBusy(true)
    setWorking(true)
    setContinuable(false)
    setError(null)
    try {
      await api.rpc('session.prompt', { sessionId: id, mode: 'queue', content: [] })
    } catch (cause) {
      if (sessionRef.current === id) {
        setError(describeCatalogFailure(cause))
        applyObservedSession(id)
      }
    } finally {
      setBusy(false)
      sendingRef.current = false
    }
  }

  /** Cancel the active turn while keeping the sidebar session available. */
  async function stopTurn(): Promise<void> {
    const id = sessionRef.current
    if (id === null || stoppingRef.current || sessionChangingRef.current) return
    stoppingRef.current = true
    setStopping(true)
    setError(null)
    try {
      await api.rpc('session.cancel', { sessionId: id })
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      stoppingRef.current = false
      setStopping(false)
    }
  }

  async function saveSettings(): Promise<void> {
    if (settings === null) return
    setSettingsSaveError(null)
    try {
      const relaySaved = await saveRelayProfiles()
      if (!relaySaved) return
      await api.updateSettings(settings)
      setSettingsBaseline(settings)
      setRelayBaseline(JSON.stringify(relayProfiles))
      setShowSettings(false)
      await refreshSessionModels(sessionRef.current)
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : String(cause)
      setError(message)
      // The chat view's error line is not visible from Settings.
      setSettingsSaveError(message)
    }
  }

  // Relay edits are part of the same Save; removing a saved profile is not
  // (removeRelayProfile applies at once and moves the baseline with it).
  const settingsDirty = (settings !== null && settingsBaseline !== null
    && JSON.stringify(settings) !== JSON.stringify(settingsBaseline))
    || (relayBaseline !== null && JSON.stringify(relayProfiles) !== relayBaseline)

  /** Drop unsaved edits: the form returns to what was last loaded or saved. */
  function discardSettings(): void {
    setSettingsSaveError(null)
    if (settingsBaseline !== null) setSettings(settingsBaseline)
    setTrustedOriginInput('')
    if (relayBaseline !== null && JSON.stringify(relayProfiles) !== relayBaseline) {
      setRelayProfiles(JSON.parse(relayBaseline) as RelayProfileDraft[])
      setRelayNotice(null)
    }
  }

  /** Load relay profiles from the llm-pi-ai settings namespace once per settings visit. */
  useEffect(() => {
    if (!showSettings || relayLoaded) return
    let cancelled = false
    void (async () => {
      try {
        const described = await api.rpc<{
          namespaces?: Array<{ ns: string; value?: Record<string, unknown> }>
        }>('settings.describe', {})
        const ns = described.namespaces?.find((candidate) => candidate.ns === 'llm-pi-ai')
        const providers = (ns?.value?.providers ?? {}) as Record<string, {
          displayName?: string
          api?: string
          baseURL?: string
          apiKeyEnv?: string
          models?: Array<{ id: string; contextWindow?: number }>
        }>
        const defaults = (described.namespaces?.find((candidate) => candidate.ns === 'agent-default-model')
          ?.value ?? {}) as { provider?: unknown }
        const refs = Object.entries(providers)
          .filter(([key]) => key.startsWith(RELAY_ROUTE_PREFIX))
          .map(([, route]) => typeof route.apiKeyEnv === 'string' ? route.apiKeyEnv : '')
          .filter((ref) => ref !== '')
        let configuredRefs = new Set<string>()
        if (refs.length > 0) {
          try {
            const creds = await api.rpc<{ credentials?: Record<string, { configured?: boolean }> }>(
              'credentials.describe',
              { refs },
            )
            configuredRefs = new Set(
              Object.entries(creds.credentials ?? {})
                .filter(([, view]) => view.configured === true)
                .map(([ref]) => ref),
            )
          } catch {
            // Credential visibility is cosmetic here; treat every token as unconfigured.
          }
        }
        const drafts = Object.entries(providers)
          .filter(([key]) => key.startsWith(RELAY_ROUTE_PREFIX))
          .map(([key, route]) => ({
            key,
            name: typeof route.displayName === 'string' && route.displayName !== '' ? route.displayName : key,
            protocol: (route.api === 'anthropic-messages' || route.api === 'openai-codex-responses'
              ? route.api
              : 'openai-completions') as RelayProfileDraft['protocol'],
            baseUrl: typeof route.baseURL === 'string' ? route.baseURL : '',
            token: '',
            tokenConfigured: route.apiKeyEnv !== undefined && configuredRefs.has(route.apiKeyEnv),
            modelsText: (route.models ?? []).map((model) => [
              model.id,
              model.contextWindow === undefined ? '' : String(model.contextWindow),
            ].filter((part) => part !== '').join(', ')).join('\n'),
            setDefault: defaults.provider === key,
          }))
        if (!cancelled) {
          setRelayProfiles(drafts)
          setRelayBaseline(JSON.stringify(drafts))
        }
      } catch {
        // The namespace may not exist yet; an empty list still allows creating profiles.
      }
      if (!cancelled) {
        setRelayLoaded(true)
        setRelayBaseline((current) => current ?? '[]')
      }
    })()
    return () => { cancelled = true }
  }, [api, showSettings, relayLoaded])

  function updateRelayProfile(index: number, patch: Partial<RelayProfileDraft>): void {
    setRelayProfiles((current) => current.map((profile, at) => at === index ? { ...profile, ...patch } : profile))
  }

  function addRelayProfile(): void {
    setRelayNotice(null)
    setRelayProfiles((current) => [...current, {
      key: '',
      name: '',
      protocol: 'openai-completions',
      baseUrl: '',
      token: '',
      tokenConfigured: false,
      modelsText: '',
      setDefault: false,
    }])
  }

  async function removeRelayProfile(index: number): Promise<void> {
    const profile = relayProfiles[index]
    setRelayProfiles((current) => current.filter((_, at) => at !== index))
    setRelayNotice(null)
    if (profile === undefined || profile.key === '') return
    // A saved profile is deleted right away, so it leaves the baseline as well.
    setRelayBaseline((current) => current === null
      ? current
      : JSON.stringify((JSON.parse(current) as RelayProfileDraft[]).filter((candidate) => candidate.key !== profile.key)))
    try {
      await api.rpc('settings.mutate', {
        ns: 'llm-pi-ai',
        ops: [{ op: 'unset', path: ['providers', profile.key] }],
      })
      try {
        await api.rpc('credentials.unset', { ref: relayTokenRef(profile.key) })
      } catch {
        // The route is gone either way; a stale credential reference harms nothing.
      }
    } catch (cause) {
      setRelayNotice(copy.settings.relaySaveFailed(cause instanceof Error ? cause.message : String(cause)))
    }
  }

  async function testRelayConnection(index: number): Promise<void> {
    const profile = relayProfiles[index]
    if (profile === undefined || relayBusy) return
    setRelayBusy(true)
    setRelayNotice(copy.settings.relayTesting)
    try {
      const { models, viaOpenaiListing } = await discoverWithFallback(api, profile)
      const ids = models.map((model) => model.id)
      if (ids.length === 0) {
        setRelayNotice(copy.settings.relayTestManualOnly)
        return
      }
      setRelayNotice(copy.settings.relayTestOk(ids.length, ids.slice(0, 4).join(', ')
        + (ids.length > 4 ? ' …' : ''))
        + (viaOpenaiListing ? copy.settings.relayOpenaiListingNote : ''))
    } catch (cause) {
      setRelayNotice(isManualOnlyDiscovery(cause)
        ? copy.settings.relayTestManualOnly
        : copy.settings.relayTestFailed(relayErrorText(cause)))
    } finally {
      setRelayBusy(false)
    }
  }

  /** Discover models from the drafted endpoint and fill the textarea in place. */
  async function fetchRelayModels(index: number): Promise<void> {
    const profile = relayProfiles[index]
    if (profile === undefined || relayBusy) return
    if (profile.baseUrl.trim() === '') {
      setRelayNotice(copy.settings.relayNeedBaseUrl)
      return
    }
    setRelayBusy(true)
    setRelayNotice(copy.settings.relayFetching)
    try {
      const { models, viaOpenaiListing } = await discoverWithFallback(api, profile)
      if (models.length === 0) {
        setRelayNotice(copy.settings.relayTestManualOnly)
        return
      }
      updateRelayProfile(index, {
        modelsText: models.map((model) => [
          model.id,
          model.contextWindow === undefined ? '' : String(model.contextWindow),
        ].filter((part) => part !== '').join(', ')).join('\n'),
      })
      setRelayNotice(copy.settings.relayFetchOk(models.length)
        + (viaOpenaiListing ? copy.settings.relayOpenaiListingNote : ''))
    } catch (cause) {
      setRelayNotice(isManualOnlyDiscovery(cause)
        ? copy.settings.relayTestManualOnly
        : copy.settings.relayTestFailed(relayErrorText(cause)))
    } finally {
      setRelayBusy(false)
    }
  }

  /**
   * Persist every relay draft: token to the credential store, route to the
   * llm-pi-ai namespace, optional default to agent-default-model.
   * @returns false when validation failed and the outer save must abort.
   */
  async function saveRelayProfiles(): Promise<boolean> {
    for (const profile of relayProfiles) {
      if (profile.name.trim() === '') {
        setRelayNotice(copy.settings.relayInvalidName)
        return false
      }
    }
    try {
      const usedKeys = new Set<string>()
      let defaultApplied = false
      for (const profile of relayProfiles) {
        let key = profile.key !== '' ? profile.key : relayRouteKey(profile.name)
        while (usedKeys.has(key)) key += '-x'
        usedKeys.add(key)
        const ref = relayTokenRef(key)
        if (profile.token.trim() !== '') {
          await api.rpc('credentials.set', { ref, value: profile.token.trim() })
        }
        const models = parseRelayModels(profile.modelsText)
        const firstModel = models[0]
        const routeValue: Record<string, unknown> = {
          displayName: profile.name.trim(),
          apiKeyEnv: ref,
          baseURL: profile.baseUrl.trim(),
          models,
          api: profile.protocol,
        }
        await api.rpc('settings.mutate', {
          ns: 'llm-pi-ai',
          ops: [{ op: 'set', path: ['providers', key], value: routeValue }],
        })
        if (profile.setDefault && !defaultApplied && models.length > 0) {
          await api.rpc('settings.mutate', {
            ns: 'agent-default-model',
            ops: [
              { op: 'set', path: ['provider'], value: key },
              { op: 'set', path: ['model'], value: firstModel?.id ?? '' },
              { op: 'unset', path: ['reasoningEffort'] },
            ],
          })
          defaultApplied = true
          // Model selection is remembered per session; the active one would
          // otherwise stay on its old provider until a new chat is started.
          const activeSessionId = sessionRef.current
          if (activeSessionId !== null && firstModel?.id !== undefined) {
            try {
              await api.rpc('session.selectModel', {
                sessionId: activeSessionId,
                provider: key,
                model: firstModel.id,
              })
            } catch {
              // Best effort: the default still applies to every new session.
            }
          }
        }
      }
      if (relayProfiles.length > 0) setRelayNotice(copy.settings.relaySavedOk)
      return true
    } catch (cause) {
      setRelayNotice(copy.settings.relaySaveFailed(cause instanceof Error ? cause.message : String(cause)))
      return false
    }
  }

  async function decideApproval(decision: ApprovalDecision): Promise<void> {
    const request = approvalQueue[0]
    if (request === undefined) return
    try {
      await api.respondToApproval(request.id, decision)
      if (decision === 'always-allow-reads') {
        setSettings((current) => current === null ? current : { ...current, sharePageContent: 'auto' })
        setSettingsBaseline((current) => current === null ? current : { ...current, sharePageContent: 'auto' })
      }
      updateApprovalQueue((current) => current.filter((entry) => entry.id !== request.id))
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    }
  }

  async function decideTabAffinity(decision: TabAffinityDecision): Promise<void> {
    if (tabAffinity === null) return
    try {
      await api.resolveTabAffinity(tabAffinity.revision, decision, sessionRef.current)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    }
  }

  /**
   * Ask the background to move this browser's visible tab back to the page the
   * assistant is bound to. A stale revision means the user already switched
   * again; the fresh state is on its way, so that case stays silent.
   */
  async function returnToControlledTab(): Promise<void> {
    if (tabAffinity === null || tabAffinityReturnPending) return
    setTabAffinityReturnPending(true)
    try {
      await api.returnToControlledTab(tabAffinity.revision)
    } catch (cause) {
      if (!(cause instanceof PanelRpcError && cause.code === 'stale-revision')) {
        setError(cause instanceof Error ? cause.message : String(cause))
      }
    } finally {
      setTabAffinityReturnPending(false)
    }
  }

  function addTrustedOrigin(): void {
    const origin = normalizeWebOrigin(trustedOriginInput)
    if (origin === null) return
    setSettings((current) => current === null
      ? current
      : { ...current, trustedActionOrigins: [...new Set([...current.trustedActionOrigins, origin])].sort() })
    setTrustedOriginInput('')
  }

  function removeTrustedOrigin(origin: string): void {
    setSettings((current) => current === null
      ? current
      : { ...current, trustedActionOrigins: current.trustedActionOrigins.filter((candidate) => candidate !== origin) })
  }

  // Pairing stores the token in the background; mirror it into the form so a
  // later Save does not write the old (empty) field back over it.
  const adoptPairedToken = (): void => {
    void chrome.storage.local.get('dshSettings').then((stored) => {
      const token = (stored.dshSettings as Partial<PanelSettings> | undefined)?.token
      if (typeof token === 'string') setSettings((prev) => prev === null ? prev : { ...prev, token })
    }).catch(() => {})
  }
  // A bridge answers and this install has never held a token: pairing starts by
  // itself. An install that holds a token never pairs by itself, whatever the
  // connection says (a process answering on the bridge's port can produce any
  // refusal): there, pairing again is an explicit action in Settings.
  const firstPairing = state !== 'connected' && bridgeFailure === 'no-token'

  // The status bar shows only the connection status; the snapshot limit is a technical detail explained on the settings page (see hint).
  // Discovery can end in a confirmed miss; that is more useful than "Disconnected".
  // A refusal only the user can fix outranks the generic transport state.
  const statusText = state !== 'connected' && bridgeFailure !== null
    ? copy.bridgeFailure[bridgeFailure]
    : state === 'stopped' && discovery === 'not-found'
      ? copy.statusNotFound
      : copy.status[state]
  const sessionMenuTitle = sessionTitle ?? copy.app.newSession
  const currentModelOption = sessionModels?.options.find((option) => (
    option.provider === sessionModels.current?.provider
    && option.id === sessionModels.current.model
  ))
  const currentModelLabel = currentModelOption?.name
    ?? (sessionModels !== null && sessionModels.options.length === 0
      ? copy.app.noModelsConfigured
      : copy.app.selectModel)
  const modelMenuGroups = (() => {
    const groups: Array<{ provider: string; providerName: string; models: SessionModelOption[] }> = []
    for (const option of sessionModels?.options ?? []) {
      const existing = groups.find((group) => group.provider === option.provider)
      if (existing === undefined) {
        groups.push({
          provider: option.provider,
          providerName: option.providerName,
          models: [option],
        })
        continue
      }
      existing.models.push(option)
    }
    return groups
  })()
  const reasoningOptions = currentModelOption?.efforts ?? []
  const currentEffort = sessionModels?.current?.reasoningEffort
  const currentEffortLabel = currentEffort === undefined
    ? undefined
    : (reasoningOptions.find((effort) => effort.id === currentEffort)?.name ?? currentEffort)
  const modelChipLabel = `${currentModelLabel}${currentEffortLabel === undefined ? '' : ` · ${currentEffortLabel}`}`
  const permissionOption = sessionPermissions?.options.find((option) => (
    option.value === sessionPermissions.current
  ))
  const permissionChipLabel = sessionPermissions === null
    ? copy.app.permissionControl
    : permissionLabel(sessionPermissions.current, permissionOption, copy)
  const defaultPermissionLabel = sessionPermissions === null
    ? null
    : permissionLabel(
      sessionPermissions.defaultPreset,
      sessionPermissions.options.find((option) => option.value === sessionPermissions.defaultPreset),
      copy,
    )
  const slashQueryText = showSlashMenu ? slashQuery(input, caretRef.current) : null
  const slashRows = (() => {
    const entries = slashEntries(
      commandDirectory?.commands ?? composerCatalogsRef.current.commands,
      skillDirectory?.skills ?? composerCatalogsRef.current.skills,
      localSlashEntries(copy),
    )
    return rankSlashEntries(entries, slashQueryText ?? '')
  })()
  // No directory yet, or a deferred Session's empty answer: the menu lists what
  // the last real Session knew and says so.
  const slashDirectoryProvisional = commandDirectory === null || commandDirectory.provisional
  const slashActiveIndex = slashRows.length === 0 ? -1 : Math.min(slashIndex, slashRows.length - 1)
  const approvalDialog = !approvalReadyForSession(queuedApproval, sessionRef.current, sessionChanging)
    ? null
    : <ApprovalDialog key={queuedApproval!.id} request={queuedApproval!} onDecision={decideApproval} copy={copy}
        onKillSwitch={engageKillSwitch} />
  const permissionDialog = permissionConfirm === null
    ? null
    : (
      <div className="approval-backdrop">
        <section
          className="approval-dialog"
          role="alertdialog"
          aria-modal="true"
          aria-labelledby="permission-confirm-title"
        >
          <div className="approval-rail" aria-hidden="true" />
          <div className="approval-heading">
            <span className="approval-shield"><ShieldIcon /></span>
            <div>
              <span className="eyebrow">{copy.app.permissionControl}</span>
              <h2 id="permission-confirm-title">{copy.app.permissionConfirmTitle(permissionConfirm.label)}</h2>
            </div>
          </div>
          <div className="approval-detail">
            <span>{copy.app.permissionControl}</span>
            <strong>{permissionConfirm.label}</strong>
          </div>
          <small className="approval-footnote">
            {copy.app.permissionConfirmBody(permissionConfirm.label, permissionConfirm.preset)}
          </small>
          <div className="approval-actions">
            <button className="deny" autoFocus onClick={() => setPermissionConfirm(null)}>
              {copy.app.permissionConfirmCancel}
            </button>
            <button
              className="allow"
              disabled={permissionBusy}
              onClick={() => { void applyPermissionPreset(permissionConfirm.preset) }}
            >
              {copy.app.permissionConfirmAccept}
            </button>
          </div>
        </section>
      </div>
    )

  if (showSettings) {
    // One layout for the whole view: named sections (SettingsSection) hold
    // cards (SettingsGroup) of rows (SettingRow / SettingToggle). A new
    // setting is one more row in the group it belongs to.
    const patch = (next: Partial<PanelSettings>): void => {
      setSettings((current) => current === null ? current : { ...current, ...next })
    }
    const trustedOriginValid = normalizeWebOrigin(trustedOriginInput) !== null
    return (
      <><SettingsKitCopyContext.Provider value={{ learnMore: copy.settings.learnMore }}><div className="settings">
        <div className="settings-heading">
          <button className="icon-button" onClick={() => setShowSettings(false)} aria-label={copy.settings.back}><BackIcon /></button>
          <h1>{copy.settings.title}</h1>
        </div>
        <div className="settings-scroll">
          <SettingsSection id="connection" title={copy.settings.sections.connection.title} help={copy.settings.sections.connection.help}>
            <SettingsGroup label={copy.settings.sections.connection.title}>
              <SettingRow label={copy.settings.bridgeAddress} help={copy.settings.bridgeHelp}>
                {(id) => (
                  <>
                    <input
                      id={id}
                      value={settings?.bridgeUrl ?? ''}
                      spellCheck={false}
                      onChange={(e) => patch({ bridgeUrl: e.target.value })}
                      placeholder={copy.settings.bridgePlaceholder}
                    />
                    <div className="bridge-detection">
                      <div className="bridge-detection-actions">
                        <button
                          type="button"
                          className="secondary"
                          onClick={() => { void runDetection() }}
                        >
                          {detecting ? copy.settings.detectCancel : copy.settings.detect}
                        </button>
                        <small>
                          {detectProgress === null
                            ? copy.settings.detectHelp
                            : copy.settings.detectProgress(detectProgress.done, detectProgress.total)}
                        </small>
                      </div>
                      {detectError === null ? null : <p className="field-error settings-error">{detectError}</p>}
                      {detected.length > 0 ? (
                        <ul className="device-list">
                          {detected.map((instance) => {
                            const current = bridgeAddress === instance.wsUrl
                            return (
                              <li key={instance.wsUrl}>
                                <button
                                  type="button"
                                  className={current ? 'device-row current' : 'device-row'}
                                  title={copy.settings.detectPick}
                                  onClick={() => patch({ bridgeUrl: instance.wsUrl })}
                                >
                                  <span className="device-address">{instance.wsUrl}</span>
                                  <span className="device-meta">
                                    {instance.sources.map((source) => copy.settings.detectSource[source]).join(' · ')}
                                    {instance.pid === undefined ? '' : ` · PID ${instance.pid}`}
                                    {current ? ` · ${copy.settings.detectCurrent}` : ''}
                                  </span>
                                </button>
                              </li>
                            )
                          })}
                        </ul>
                      ) : detectAttempted && !detecting ? (
                        <p className="field-error settings-error">{copy.settings.detectEmpty}</p>
                      ) : null}
                    </div>
                  </>
                )}
              </SettingRow>
              <SettingRow label={copy.settings.token} help={copy.settings.tokenHelp}>
                {(id) => (
                  <input
                    id={id}
                    type="password"
                    value={settings?.token ?? ''}
                    onChange={(e) => patch({ token: e.target.value })}
                    placeholder={copy.settings.tokenPlaceholder}
                  />
                )}
              </SettingRow>
              <div className="setting-row connection-row">
                <div className="connection-state" role="status">
                  <span className={`dot ${state}`} aria-hidden="true" />
                  <span className="connection-state-copy">
                    {bridgeAddress === null || state !== 'connected'
                      ? <small>{statusText}</small>
                      : <small className="device-connected">{copy.settings.detectConnected(bridgeAddress)}</small>}
                    {standing === null
                      ? null
                      : <small data-testid="standing-work">{copy.settings.staysConnected(standing)}</small>}
                  </span>
                </div>
                {!settingsDirty && (
                  <button type="button" className="secondary" onClick={() => { void saveSettings() }}>{copy.settings.reconnect}</button>
                )}
              </div>
            </SettingsGroup>
            <SettingsGroup label={copy.pairing.title}>
              <PairingCard api={api} copy={copy.pairing} titled={false} mode={bridgeFailure === 'no-token' ? 'first' : 'again'} onPaired={adoptPairedToken} />
            </SettingsGroup>
          </SettingsSection>

          <SettingsSection id="appearance" title={copy.settings.sections.appearance.title} help={copy.settings.sections.appearance.help}>
            <SettingsGroup label={copy.settings.sections.appearance.title}>
              <SettingRow label={copy.settings.language} help={copy.settings.languageHelp}
                control={(id) => (
                  <select
                    id={id}
                    value={localePreference}
                    onChange={(event) => changeUiLocale(event.target.value as UiLocalePreference)}
                  >
                    <option value="auto">{copy.settings.languageAuto}</option>
                    <option value="en">{copy.settings.languageEnglish}</option>
                    <option value="zh">{copy.settings.languageChinese}</option>
                  </select>
                )} />
              <SettingRow label={copy.settings.theme} help={copy.settings.themeHelp}
                control={(id) => (
                  <select
                    id={id}
                    className="theme-select"
                    value={themePreference}
                    onChange={(event) => changeTheme(event.target.value as ThemePreference)}
                  >
                    <option value="auto">{copy.settings.themeAuto}</option>
                    <option value="light">{copy.settings.themeLight}</option>
                    <option value="dark">{copy.settings.themeDark}</option>
                  </select>
                )} />
              <div className="setting-row">
                <div className="setting-row-main">
                  <div className="setting-row-copy">
                    <span className="setting-label">{copy.textSize.title}</span>
                    <p className="setting-help">{copy.settings.textSizeHelp}</p>
                  </div>
                  <div className="setting-row-control settings-text-size" role="group" aria-label={copy.textSize.title}>
                    <button type="button" className="secondary icon" disabled={uiScaleAtLimit(uiScale, -1)}
                      onClick={() => changeUiScale(stepUiScale(uiScaleRef.current, -1))}
                      aria-label={copy.textSize.smaller} title={copy.textSize.smaller}>
                      <MinusIcon />
                    </button>
                    <span className="settings-text-size-value" role="status"
                      aria-label={copy.textSize.value(formatUiScale(uiScale))}>{formatUiScale(uiScale)}</span>
                    <button type="button" className="secondary icon" disabled={uiScaleAtLimit(uiScale, 1)}
                      onClick={() => changeUiScale(stepUiScale(uiScaleRef.current, 1))}
                      aria-label={copy.textSize.larger} title={copy.textSize.larger}>
                      <PlusIcon />
                    </button>
                    <button type="button" className="secondary" disabled={uiScale === DEFAULT_UI_SCALE}
                      onClick={() => changeUiScale(DEFAULT_UI_SCALE)}>{copy.textSize.reset}</button>
                  </div>
                </div>
              </div>
            </SettingsGroup>
          </SettingsSection>

          <SettingsSection id="permissions" title={copy.settings.sections.permissions.title} help={copy.settings.sections.permissions.help}>
            <SettingsGroup title={copy.settings.groups.access} className="preference-toggles">
              <SettingRow label={copy.settings.pageSharing} help={copy.settings.pageSharingHelp}
                control={(id) => (
                  <select
                    id={id}
                    value={settings?.sharePageContent ?? 'auto'}
                    disabled={settings?.unrestrictedBrowserAccess ?? false}
                    onChange={(e) => patch({ sharePageContent: e.target.value as PanelSettings['sharePageContent'] })}
                  >
                    <option value="auto">{copy.settings.sharingAuto}</option>
                    <option value="ask">{copy.settings.sharingAsk}</option>
                    <option value="off">{copy.settings.sharingOff}</option>
                  </select>
                )} />
              <SettingToggle
                title={copy.settings.unrestrictedBrowserAccess}
                help={copy.settings.unrestrictedBrowserAccessHelp}
                more={<p>{copy.settings.unrestrictedBrowserAccessMore}</p>}
                checked={settings?.unrestrictedBrowserAccess ?? false}
                onChange={(checked) => patch({ unrestrictedBrowserAccess: checked })}
              />
              {/* Auto approve (docs/auto-approve-design.md): new conversations start with it on. */}
              <SettingToggle
                title={copy.autoReview.settingTitle}
                help={copy.autoReview.settingHelp}
                more={<p>{copy.autoReview.settingMore}</p>}
                checked={settings?.autoApproveDefault ?? false}
                onChange={(checked) => patch({ autoApproveDefault: checked })}
              />
              {settings !== null && (
                <TaintExemptionSettings
                  locale={locale}
                  value={{
                    taintExemptLocalPages: settings.taintExemptLocalPages,
                    taintExemptTrustedSites: settings.taintExemptTrustedSites,
                    taintLocalOrigins: settings.taintLocalOrigins,
                    taintTrustedSites: settings.taintTrustedSites,
                    taintTrustConfirmed: settings.taintTrustConfirmed,
                    siteRules: settings.siteRules,
                    trustedActionOrigins: settings.trustedActionOrigins,
                  }}
                  onChange={(next) => patch(next)}
                />
              )}
            </SettingsGroup>
            {settings !== null && (
              <SitePolicySettings
                locale={locale}
                value={{ siteRules: settings.siteRules, siteDefaultsEnabled: settings.siteDefaultsEnabled, strictSites: settings.strictSites }}
                onChange={(next) => patch(next)}
              >
                <SettingRow className="trusted-origins" label={copy.settings.trustedOrigins}
                  help={copy.settings.trustedOriginsHelp} more={<><p>{copy.settings.trustedOriginsMore}</p><p className="trusted-note">{copy.sitePolicy.trustedNote}</p></>}>
                  {(id) => (
                    <>
                      <EntryAdd
                        id={id}
                        label={copy.settings.trustedOriginInput}
                        value={trustedOriginInput}
                        placeholder="https://example.com"
                        valid={trustedOriginValid}
                        error={copy.settings.invalidOrigin}
                        addLabel={copy.settings.add}
                        onChange={setTrustedOriginInput}
                        onAdd={addTrustedOrigin}
                      />
                      <EntryList
                        entries={(settings.trustedActionOrigins).map((origin) => ({ key: origin, value: origin }))}
                        empty={copy.settings.noTrustedOrigins}
                        removeLabel={(entry) => copy.settings.removeOrigin(entry.value)}
                        onRemove={(entry) => removeTrustedOrigin(entry.key)}
                      />
                    </>
                  )}
                </SettingRow>
              </SitePolicySettings>
            )}
            <SettingsGroup title={copy.settings.groups.debugger}>
              <SettingToggle
                title={copy.settings.allowDevTools}
                help={copy.settings.allowDevToolsHelp}
                more={<p>{copy.settings.allowDevToolsMore}</p>}
                disabled={devToolsStatus !== null && !devToolsStatus.supported}
                checked={settings?.allowDevTools ?? false}
                onChange={(checked) => patch({ allowDevTools: checked })}
                after={(
                  <>
                    {/* The state belongs to this switch, so it reads as its detail
                        line rather than as a setting of its own. */}
                    <p className={`devtools-status${hasDevToolsError(devToolsStatus) ? ' is-error' : ''}`} role="status">
                      {devToolsStatusText(devToolsStatus, copy)}
                    </p>
                    {devToolsStatus?.attached === true && (
                      <button type="button" className="secondary" onClick={() => { void api.detachDevTools().catch(() => {}) }}>
                        {copy.settings.devToolsDetach}
                      </button>
                    )}
                  </>
                )}
              />
              {devToolsStatus?.supported !== false && (
                <SettingToggle
                  title={copy.settings.catchPageDialogs}
                  help={copy.settings.catchPageDialogsHelp}
                  more={<p>{copy.settings.catchPageDialogsMore}</p>}
                  checked={settings?.catchPageDialogs ?? false}
                  onChange={(checked) => patch({ catchPageDialogs: checked })}
                />
              )}
            </SettingsGroup>
          </SettingsSection>

          <SettingsSection id="behaviour" title={copy.settings.sections.behaviour.title} help={copy.settings.sections.behaviour.help}>
            <SettingsGroup label={copy.settings.sections.behaviour.title}>
              <SettingToggle
                title={copy.settings.approvalNotifications}
                help={copy.settings.approvalNotificationsHelp}
                more={<p>{copy.settings.approvalNotificationsMore}</p>}
                checked={settings?.approvalNotifications ?? true}
                onChange={(checked) => patch({ approvalNotifications: checked })}
              />
              <SettingRow label={copy.settings.approvalTimeout} help={copy.settings.approvalTimeoutHelp}
                more={<p>{copy.settings.approvalTimeoutMore}</p>}
                control={(id) => (
                  <input
                    id={id}
                    className="number-input"
                    type="number"
                    min={1}
                    max={14}
                    step={1}
                    value={settings?.approvalTimeoutMinutes ?? 10}
                    onChange={(event) => patch({ approvalTimeoutMinutes: Number(event.target.value) })}
                  />
                )} />
              <SettingToggle
                title={copy.settings.autoResumeSession}
                help={copy.settings.autoResumeSessionHelp}
                checked={settings?.autoResumeSession ?? true}
                onChange={(checked) => patch({ autoResumeSession: checked })}
              />
              <SettingToggle
                title={copy.settings.showAgentOverlay}
                help={copy.settings.showAgentOverlayHelp}
                checked={settings?.showAgentOverlay ?? true}
                onChange={(checked) => patch({ showAgentOverlay: checked })}
              />
            </SettingsGroup>
          </SettingsSection>

          <SettingsSection id="automation" defaultOpen={false} title={copy.settings.sections.automation.title} help={copy.settings.sections.automation.help}>
            <SettingsGroup label={copy.settings.allowPageWatchers}>
              <SettingToggle
                title={copy.settings.allowPageWatchers}
                help={copy.settings.allowPageWatchersHelp}
                more={<p>{copy.settings.allowPageWatchersMore}</p>}
                checked={settings?.allowPageWatchers ?? false}
                onChange={(checked) => patch({ allowPageWatchers: checked })}
              />
            </SettingsGroup>
            <DevLoopSettings
              api={api}
              locale={locale}
              note={copy.settings.appliesImmediately}
              activeTab={async () => (await chrome.tabs.query({ active: true, currentWindow: true }))[0]}
            />
            <LearningSettings locale={locale} note={copy.settings.appliesImmediately}
              {...(sessionRef.current === null ? {} : { sessionId: sessionRef.current })} />
          </SettingsSection>

          <SettingsSection id="models" defaultOpen={false} title={copy.settings.sections.models.title} help={copy.settings.sections.models.help}>
            <section className="settings-group relay-config" aria-label={copy.settings.relaySection}>
              <p className="settings-note">{copy.settings.relayHelp}</p>
              {relayProfiles.length === 0 && <p className="entry-empty">{copy.settings.relayEmpty}</p>}
              {relayProfiles.map((profile, index) => (
                <div className="settings-panel relay-profile" key={profile.key === '' ? `new-${index}` : profile.key}>
                  <SettingRow label={copy.settings.relayName}>
                    {(id) => (
                      <input
                        id={id}
                        value={profile.name}
                        onChange={(event) => updateRelayProfile(index, { name: event.target.value })}
                        placeholder={copy.settings.relayNamePlaceholder}
                      />
                    )}
                  </SettingRow>
                  <SettingRow label={copy.settings.relayProtocol}>
                    {(id) => (
                      <select
                        id={id}
                        value={profile.protocol}
                        onChange={(event) => updateRelayProfile(index, {
                          protocol: event.target.value as RelayProfileDraft['protocol'],
                        })}
                      >
                        <option value="openai-completions">{copy.settings.relayProtocolOpenai}</option>
                        <option value="openai-codex-responses">{copy.settings.relayProtocolCodex}</option>
                        <option value="anthropic-messages">{copy.settings.relayProtocolClaude}</option>
                      </select>
                    )}
                  </SettingRow>
                  <SettingRow label={copy.settings.relayBaseUrl}>
                    {(id) => (
                      <input
                        id={id}
                        value={profile.baseUrl}
                        spellCheck={false}
                        onChange={(event) => updateRelayProfile(index, { baseUrl: event.target.value })}
                        placeholder="https://api.example.com/v1"
                      />
                    )}
                  </SettingRow>
                  <SettingRow label={copy.settings.relayToken}>
                    {(id) => (
                      <input
                        id={id}
                        type="password"
                        value={profile.token}
                        onChange={(event) => updateRelayProfile(index, { token: event.target.value })}
                        placeholder={copy.settings.relayTokenPlaceholder(profile.tokenConfigured)}
                      />
                    )}
                  </SettingRow>
                  <SettingRow className="relay-models" label={copy.settings.relayModels} help={copy.settings.relayModelsHelp}
                    control={(
                      <button type="button" className="secondary relay-fetch" disabled={profile.baseUrl.trim() === '' || relayBusy}
                        onClick={() => { void fetchRelayModels(index) }}>
                        {copy.settings.relayFetchModels}
                      </button>
                    )}>
                    {(id) => (
                      <textarea
                        id={id}
                        rows={3}
                        spellCheck={false}
                        value={profile.modelsText}
                        onChange={(event) => updateRelayProfile(index, { modelsText: event.target.value })}
                        placeholder={copy.settings.relayModelsPlaceholder}
                      />
                    )}
                  </SettingRow>
                  <SettingToggle
                    title={copy.settings.relaySetDefault}
                    help={copy.settings.relaySetDefaultHelp}
                    checked={profile.setDefault}
                    onChange={(checked) => setRelayProfiles((current) => current.map((candidate, at) => at === index
                      ? { ...candidate, setDefault: checked }
                      : candidate))}
                  />
                  <div className="setting-row relay-profile-actions">
                    <button
                      type="button"
                      className="secondary"
                      disabled={profile.name.trim() === '' || profile.baseUrl.trim() === ''}
                      onClick={() => { void testRelayConnection(index) }}
                    >
                      {copy.settings.relayTest}
                    </button>
                    <button type="button" className="danger" onClick={() => { void removeRelayProfile(index) }}>
                      {copy.settings.relayRemove}
                    </button>
                  </div>
                </div>
              ))}
              {relayNotice !== null && <p className="settings-note relay-notice" role="status">{relayNotice}</p>}
              <div>
                <button type="button" className="secondary" onClick={addRelayProfile}>{copy.settings.relayAdd}</button>
              </div>
            </section>
          </SettingsSection>

          <SettingsSection id="about" title={copy.settings.sections.about.title} help={copy.settings.sections.about.help}>
            <UpdateCard copy={copy.update} />
            <SettingsGroup label={copy.audit.section}>
              <SettingRow className="audit-export" label={copy.audit.section} help={copy.audit.help} more={<p>{copy.audit.more}</p>}>
                <button type="button" className="secondary" disabled={auditExport.busy || state !== 'connected'}
                  onClick={() => { void exportAuditLog() }}>
                  {auditExport.busy ? copy.audit.exporting : copy.audit.exportButton}
                </button>
                {auditExport.message !== undefined && (
                  <p className={`audit-export-status${auditExport.error === true ? ' field-error' : ''}`} role="status">{auditExport.message}</p>
                )}
              </SettingRow>
              <div className="setting-row">
                <span className="setting-label">{copy.settings.pageSnapshots}</span>
                <p className="setting-help">{copy.settings.snapshotHint(caps?.snapshotMaxChars ?? DEFAULT_SNAPSHOT_MAX_CHARS)}</p>
              </div>
            </SettingsGroup>
            <UninstallCard copy={copy.uninstall} />
          </SettingsSection>
        </div>
        {(settingsDirty || settingsSaveError !== null) && (
          <div className="settings-savebar" role="region" aria-label={copy.settings.unsavedChanges}>
            {settingsSaveError !== null && <p className="field-error" role="alert">{settingsSaveError}</p>}
            {settingsDirty && (
              <div className="settings-actions">
                <span className="settings-savebar-label">{copy.settings.unsavedChanges}</span>
                <button type="button" className="secondary" onClick={discardSettings}>{copy.settings.discard}</button>
                <button type="button" className="primary" onClick={() => { void saveSettings() }}>{copy.settings.save}</button>
              </div>
            )}
          </div>
        )}
      </div></SettingsKitCopyContext.Provider>{approvalDialog}</>
    )
  }

  return (
    <><div className="app">
      <header className="topbar">
        <span className="connection" role="status" title={statusText}>
          <span className={`dot ${state}`} aria-hidden="true" />
          <span className="connection-label">{statusText}</span>
        </span>
        <button className="session-menu-trigger" disabled={state !== 'connected' || sessionSwitchBlocked}
          aria-expanded={showSessionPicker} aria-label={copy.app.openSessions}
          onClick={() => { void openSessionPicker() }} title={sessionMenuTitle}>
          <span>{sessionMenuTitle}</span>
          <ChevronDownIcon />
        </button>
        <div className="topbar-actions">
          <button className="icon-button kill-switch-trigger" disabled={killSwitchEngaged}
            onClick={engageKillSwitch}
            aria-label={copy.killSwitch.engage} title={copy.killSwitch.engageHint}>
            <StopIcon />
          </button>
          <button className="icon-button new-session-trigger" disabled={state !== 'connected' || sessionSwitchBlocked}
            onClick={() => { void startNewSession() }}
            aria-label={copy.app.newSession} title={copy.app.newSession}>
            <PlusIcon />
          </button>
          <button className="icon-button text-size-trigger" onClick={() => setShowTextSize((open) => !open)}
            aria-expanded={showTextSize} aria-label={copy.textSize.open} title={copy.textSize.open}>
            <TextSizeIcon />
          </button>
          <button className="icon-button settings-trigger" onClick={() => {
            setShowModelPicker(false)
            setShowSettings(true)
          }}
            aria-label={copy.app.openSettings} title={copy.app.settings}><SettingsIcon /></button>
        </div>
      </header>
      <TaintBanner sessionId={sessionRef.current} locale={locale} onTrusted={loadStoredSettings} autoApprove={autoApproveOnFor(autoApproveState, sessionRef.current)} />
      <WatchersCard locale={locale} />
      {firstPairing && !killSwitchEngaged
        // Keyed by the bridge address: a request is for one bridge, so a new address asks anew.
        ? <PairingCard key={bridgeAddress ?? ''} api={api} copy={copy.pairing} mode="first" needed autoStart onPaired={adoptPairedToken} />
        : null}
      {showTextSize && (
        <TextSizePanel scale={uiScale} copy={copy}
          onStep={(direction) => changeUiScale(stepUiScale(uiScaleRef.current, direction))}
          onReset={() => changeUiScale(DEFAULT_UI_SCALE)} />
      )}
      {killSwitchEngaged && (
        <section className="kill-switch-banner" role="alert">
          <strong>{copy.killSwitch.title}</strong>
          <p>{copy.killSwitch.body}</p>
          <button className="secondary" onClick={() => { void api.releaseKillSwitch().catch(() => {}) }}>
            {copy.killSwitch.reconnect}
          </button>
        </section>
      )}
      <AgentControls
        state={pauseState}
        working={working && state === 'connected'}
        copy={copy}
        onPause={pauseAfterStep}
        onTakeOver={takeOver}
        onResume={resumeAgent}
      />
      <LearningPanel locale={locale} connected={state === 'connected'} {...(sessionRef.current === null ? {} : { sessionId: sessionRef.current })} />
      <TabAffinityBanner
        state={tabAffinity}
        copy={copy}
        onDecision={decideTabAffinity}
        onReturn={returnToControlledTab}
        returnPending={tabAffinityReturnPending}
      />
      {showSessionPicker && (
        <section className="session-picker" aria-label={copy.app.sessions}>
          <div className="session-picker-head">
            <strong>{copy.app.sessions}</strong>
            <button className="session-new" disabled={state !== 'connected' || sessionSwitchBlocked}
              onClick={() => { void startNewSession() }}>
              {copy.app.newSession}
            </button>
          </div>
          {loadingSessions
            ? <p className="session-empty">{copy.app.sessionPickerLoading}</p>
            : sessionList.length === 0
              ? <p className="session-empty">{copy.app.sessionPickerEmpty}</p>
              : (
                <ul className="session-list">
                  {sessionList.map((entry) => {
                    const title = sessionDisplayTitle(entry)
                    return (
                      <li key={entry.sessionId}>
                        <button disabled={sessionSwitchBlocked}
                          aria-current={entry.sessionId === sessionRef.current ? 'true' : undefined}
                          onClick={() => { void resumeSession(entry) }}>
                          <span className="session-title" title={title}>{title}</span>
                          <span className="session-meta">
                            <span className="session-time">{new Date(entry.updatedAt).toLocaleString()}</span>
                            {entry.cwd !== undefined && <span className="session-cwd" title={entry.cwd}>{entry.cwd}</span>}
                          </span>
                        </button>
                        {!entry.running && (
                          <button className="icon-button session-delete" disabled={sessionSwitchBlocked}
                            aria-label={copy.app.deleteSession} title={copy.app.deleteSession}
                            onClick={() => { void deleteSession(entry) }}>
                            <TrashIcon />
                          </button>
                        )}
                      </li>
                    )
                  })}
                </ul>
              )}
        </section>
      )}
      <div className="messages-pane">
      <div className="messages" ref={scrollRef} onScroll={syncScrollBottom}>
        {rows.length === 0 && streamRow === null && !working && (
          <div className="empty">
            <span className="empty-logo"><img src={whaleUrl} alt="" /></span>
            <div>
              <h1>{copy.app.emptyTitle}</h1>
              <p>{copy.app.emptyDescription}</p>
            </div>
            <button disabled={!sessionReady}
              onClick={() => { void send(copy.app.overviewPrompt) }}>
              {copy.app.overviewPage}
            </button>
          </div>
        )}
        {rows.map((row) => (
          <div key={row.seq} className={`row ${row.kind}`}>
            {row.kind === 'assistant' && <span className="assistant-avatar"><img src={whaleUrl} alt={copy.app.assistant} /></span>}
            {row.kind === 'tool'
              ? <StepTimeline row={row} sessionId={sessionRef.current ?? ''} api={api} copy={copy} reviewing={reviewingCalls} />
              : <MessageBody row={row} sessionId={sessionRef.current ?? ''} api={api} copy={copy} />}
          </div>
        ))}
        {streamRow !== null && (
          <div className="row assistant" aria-live="polite">
            <span className="assistant-avatar"><img src={whaleUrl} alt={copy.app.assistant} /></span>
            <MessageBody row={streamRow} sessionId={sessionRef.current ?? ''} api={api} copy={copy} />
          </div>
        )}
        {working && streamRow === null && question === null && rows[rows.length - 1]?.status !== 'running' && (
          <div className="ai-progress" role="status" aria-label={copy.app.assistantWorking}>
            <span className="assistant-avatar"><img src={whaleUrl} alt="" /></span>
            <span className="progress-dots" aria-hidden="true"><i /><i /><i /></span>
            <span>{rows[rows.length - 1]?.kind === 'tool' ? copy.app.organizingResults : copy.app.thinking}</span>
          </div>
        )}
        {continuable && !working && question === null && (
          <button type="button" className="continue-generation" disabled={!sessionReady || busy}
            onClick={() => { void continueGeneration() }}>
            {copy.app.continueGeneration}
          </button>
        )}
      </div>
      {!atBottom && (
        <button
          type="button"
          className="scroll-to-bottom"
          aria-label={copy.app.scrollToBottom}
          title={copy.app.scrollToBottom}
          onClick={() => scrollMessagesToBottom()}
        >
          <ChevronDownIcon />
        </button>
      )}
      </div>
      {question !== null && (
        <QuestionCard
          key={`${question.sessionId}:${question.rpcId}`}
          question={question}
          copy={copy}
          submitting={questionSubmitting}
          onAnswer={(answers) => { void answerQuestion(question, answers) }}
          onDismiss={() => { void dismissQuestion(question) }}
        />
      )}
      {error !== null && <div className="error">{error}</div>}
      {notice !== null && <div className="notice">{notice}</div>}
      {sessionRef.current !== null && hostSessionIds.has(sessionRef.current) && <div className="notice">{copy.app.hostSessionNote}</div>}
      <footer className="composer">
        {showSlashMenu ? (
          <div className="slash-menu" role="listbox" aria-label={copy.app.slashMenu} ref={slashMenuRef}>
            {slashRows.length === 0 ? (
              <div className="slash-menu-empty">{copy.app.slashEmpty}</div>
            ) : (
              ['command', 'skill', 'local'].map((kind) => {
                const rows = slashRows
                  .map((entry, index) => ({ entry, index }))
                  .filter((row) => row.entry.kind === kind)
                if (rows.length === 0) return null
                return (
                  <div className="slash-menu-group" role="group" key={kind}>
                    <div className="slash-menu-group-title">
                      {kind === 'command'
                        ? copy.app.slashCommands
                        : kind === 'skill' ? copy.app.slashSkills : copy.app.slashLocal}
                    </div>
                    {rows.map(({ entry, index }) => (
                      <button
                        key={`${entry.kind}:${entry.name}`}
                        type="button"
                        role="option"
                        aria-selected={index === slashActiveIndex}
                        className={index === slashActiveIndex ? 'slash-menu-row isActive' : 'slash-menu-row'}
                        onMouseDown={(event) => {
                          event.preventDefault()
                          pickSlashEntry(entry)
                        }}
                      >
                        <span className="slash-menu-name">/{entry.name}</span>
                        <span className="slash-menu-detail">{entry.description}</span>
                        {entry.userOnly ? (
                          <span className="slash-menu-badge">{copy.app.slashUserOnly}</span>
                        ) : null}
                      </button>
                    ))}
                  </div>
                )
              })
            )}
            {slashDirectoryProvisional ? (
              <div className="slash-menu-footnote">{copy.app.slashProvisional}</div>
            ) : null}
          </div>
        ) : null}
        <div
          className="composer-box"
          onDragOver={(event) => {
            if (event.dataTransfer.types.includes('Files')) event.preventDefault()
          }}
          onDrop={(event) => {
            const files = [...event.dataTransfer.files].filter((file) => file.type.startsWith('image/'))
            if (files.length === 0) return
            event.preventDefault()
            if (imageLimits === null) {
              setError(copy.app.imageUnavailable)
              return
            }
            void addImageFiles(files)
          }}
        >
          {selection !== null && (
            <SelectionQuote
              selection={{ ...selection, quote: selection.text }}
              copy={copy}
              label={copy.app.selectionChip}
              onRemove={dismissSelection}
            />
          )}
          {draftImages.length > 0 && (
            <div className="draft-images" aria-label={copy.app.addImages}>
              {draftImages.map((image) => {
                const name = image.name ?? copy.app.image
                return (
                  <span className="draft-image" key={image.id}>
                    <img src={draftImageDataUrl(image)} alt={name} />
                    <button
                      type="button"
                      disabled={busy || addingImages}
                      aria-label={copy.app.removeImage(name)}
                      title={copy.app.removeImage(name)}
                      onClick={() => setDraft((current) => ({
                        ...current,
                        images: current.images.filter((item) => item.id !== image.id),
                      }))}
                    >×</button>
                  </span>
                )
              })}
            </div>
          )}
          <textarea
            value={input}
            onChange={(e) => {
              if (!sendingRef.current) setDraft((current) => ({ ...current, text: e.target.value }))
              const caret = e.target.selectionStart ?? e.target.value.length
              caretRef.current = caret
              const openingMenu = slashQuery(e.target.value, caret) !== null
              if (openingMenu && !showSlashMenu) void refreshComposerCatalogs(sessionRef.current, false)
              setShowSlashMenu(openingMenu)
              setSlashIndex(0)
            }}
            onKeyDown={(e) => {
              // isComposing: Enter while an IME is composing confirms the candidate; it does not send.
              if (e.nativeEvent.isComposing) return
              if (showSlashMenu && slashRows.length > 0) {
                if (e.key === 'ArrowDown') {
                  e.preventDefault()
                  setSlashIndex((index) => (index + 1) % slashRows.length)
                  return
                }
                if (e.key === 'ArrowUp') {
                  e.preventDefault()
                  setSlashIndex((index) => (index - 1 + slashRows.length) % slashRows.length)
                  return
                }
                if (e.key === 'Escape' || (e.key === 'Tab' && e.shiftKey)) {
                  e.preventDefault()
                  setShowSlashMenu(false)
                  return
                }
                if ((e.key === 'Enter' && !e.shiftKey) || e.key === 'Tab') {
                  e.preventDefault()
                  acceptSlashMenu()
                  return
                }
              }
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault()
                void send()
              }
            }}
            onPaste={(e) => {
              const files = transferredImageFiles(e.clipboardData)
              if (files.length === 0) return
              e.preventDefault()
              if (imageLimits === null) {
                setError(copy.app.imageUnavailable)
                return
              }
              void addImageFiles(files)
            }}
            placeholder={state === 'connected' ? copy.app.connectedPlaceholder : copy.app.disconnectedPlaceholder}
            disabled={!sessionReady || busy || (sessionRef.current !== null && hostSessionIds.has(sessionRef.current))}
            rows={2}
          />
          <div className="composer-actions">
            <span className="composer-actions-start">
              <input
                ref={fileInputRef}
                className="image-file-input"
                type="file"
                accept={imageLimits?.mediaTypes.join(',')}
                multiple
                tabIndex={-1}
                onChange={(event) => {
                  const files = [...(event.target.files ?? [])]
                  event.target.value = ''
                  void addImageFiles(files)
                }}
              />
              <button
                type="button"
                className="attachment-button"
                disabled={!sessionReady || busy || addingImages || imageLimits === null
                  || draftImages.length >= imageLimits.maxImagesPerMessage}
                aria-label={copy.app.addImages}
                title={imageLimits === null ? copy.app.imageUnavailable : copy.app.addImages}
                onClick={() => fileInputRef.current?.click()}
              ><AttachmentIcon /></button>
              <span>{copy.app.composerHelp}</span>
            </span>
            {working ? (
              <button
                className="stop-button"
                onClick={() => { void stopTurn() }}
                disabled={!sessionReady || stopping}
                aria-label={stopping ? copy.app.stoppingTurn : copy.app.stopTurn}
                title={stopping ? copy.app.stoppingTurn : copy.app.stopTurn}
              >
                <span className="stop-glyph" aria-hidden="true" />
              </button>
            ) : (
              <button onClick={() => void send()}
                disabled={!sessionReady || busy || addingImages
                  || (input.trim() === '' && draftImages.length === 0 && selection === null)}
                aria-label={copy.app.sendMessage}><SendIcon /></button>
            )}
          </div>
        </div>
        {state === 'connected' ? (
          <div className="composer-controls">
            <AutoApproveControl api={api} copy={copy} sessionId={sessionRef.current} disabled={sessionChanging} />
            <div className="composer-chip" ref={permissionPickerRef}>
              <button
                type="button"
                className="composer-chip-trigger"
                aria-expanded={showPermissionPicker}
                aria-haspopup="listbox"
                aria-label={copy.app.permissionControl}
                title={permissionChipLabel}
                disabled={!sessionReady || permissionBusy || sessionPermissions === null
                  || !sessionPermissions.routable}
                onClick={() => {
                  setShowPermissionPicker((open) => !open)
                  setShowModelPicker(false)
                  setPermissionError(null)
                }}
              >
                <span>{permissionChipLabel}</span>
                <ChevronDownIcon />
              </button>
              {showPermissionPicker && sessionPermissions !== null ? (
                <div className="composer-chip-menu" role="listbox" aria-label={copy.app.permissionMenu}>
                  {!sessionPermissions.options.some((option) => option.value === sessionPermissions.current) ? (
                    <button type="button" role="option" aria-selected disabled className="isSelected">
                      <span>{permissionChipLabel}</span>
                    </button>
                  ) : null}
                  {sessionPermissions.options.map((option) => {
                    const selected = option.value === sessionPermissions.current
                    const label = permissionLabel(option.value, option, copy)
                    return (
                      <button
                        key={option.value}
                        type="button"
                        role="option"
                        aria-selected={selected}
                        className={selected ? 'isSelected' : undefined}
                        title={option.description ?? label}
                        onClick={() => requestPermissionPreset(option.value, label)}
                      >
                        <span>{label}</span>
                        {isExperimentalPreset(option.value)
                          ? <span className="preset-badge">{copy.app.permissionExperimental}</span>
                          : null}
                      </button>
                    )
                  })}
                  {sessionPermissions.provisional ? (
                    <div className="chip-menu-footnote">{copy.app.permissionPendingHint}</div>
                  ) : null}
                  {defaultPermissionLabel !== null && !sessionPermissions.provisional ? (
                    <div className="chip-menu-footnote">
                      {copy.app.permissionDefaultHint(defaultPermissionLabel)}
                    </div>
                  ) : null}
                </div>
              ) : null}
            </div>
            <div className="composer-model" ref={modelPickerRef}>
              <button
                type="button"
                className="composer-chip-trigger"
                aria-expanded={showModelPicker}
                aria-haspopup="listbox"
                aria-label={copy.app.selectModel}
                title={modelChipLabel}
                disabled={!sessionReady || addingImages || modelSelecting
                  || sessionModels === null || sessionModels.options.length === 0}
                onClick={() => {
                  setShowModelPicker((open) => !open)
                  setShowPermissionPicker(false)
                }}
              >
                <span>{modelChipLabel}</span>
                <ChevronDownIcon />
              </button>
              {showModelPicker && sessionModels !== null && sessionModels.options.length > 0 ? (
                <div className="composer-model-menu" role="listbox" aria-label={copy.app.selectModel}>
                  {modelMenuGroups.map((group) => (
                    <div key={group.provider} className="composer-model-group" role="group" aria-label={group.providerName}>
                      {modelMenuGroups.length > 1 ? (
                        <div className="composer-model-group-title">{group.providerName}</div>
                      ) : null}
                      {group.models.map((option) => {
                        const selected = sessionModels.current?.provider === option.provider
                          && sessionModels.current.model === option.id
                        return (
                          <button
                            key={`${option.provider}:${option.id}`}
                            type="button"
                            role="option"
                            aria-selected={selected}
                            className={selected ? 'isSelected' : undefined}
                            title={`${option.providerName} · ${option.name}`}
                            onClick={() => { void selectSessionModel(option) }}
                          >
                            <span>{option.name}</span>
                          </button>
                        )
                      })}
                    </div>
                  ))}
                  {currentModelOption !== undefined && reasoningOptions.length > 0 ? (
                    <div className="composer-model-group" role="group" aria-label={copy.app.modelReasoning}>
                      <div className="composer-model-group-title">{copy.app.modelReasoning}</div>
                      <button
                        type="button"
                        role="option"
                        aria-selected={sessionModels.current?.reasoningEffort === undefined}
                        className={sessionModels.current?.reasoningEffort === undefined ? 'isSelected' : undefined}
                        onClick={() => { void selectReasoningEffort(currentModelOption, undefined) }}
                      >
                        <span>{copy.app.modelReasoningDefault}</span>
                      </button>
                      {reasoningOptions.map((effort) => (
                        <button
                          key={effort.id}
                          type="button"
                          role="option"
                          aria-selected={sessionModels.current?.reasoningEffort === effort.id}
                          className={sessionModels.current?.reasoningEffort === effort.id ? 'isSelected' : undefined}
                          onClick={() => { void selectReasoningEffort(currentModelOption, effort.id) }}
                        >
                          <span>{effort.name}</span>
                        </button>
                      ))}
                    </div>
                  ) : null}
                </div>
              ) : null}
            </div>
            {permissionError !== null ? (
              <div className="composer-chip-note">{permissionError}</div>
            ) : null}
            {sessionModels !== null && sessionModels.options.length === 0 ? (
              <div className="composer-chip-note">
                <span>{sessionModels.error ?? copy.app.modelUnavailable}</span>
                <button type="button" onClick={() => { void refreshComposerDirectories() }}>
                  {copy.app.retry}
                </button>
              </div>
            ) : null}
          </div>
        ) : null}
      </footer>
    </div>{permissionDialog}{approvalDialog}</>
  )
}
