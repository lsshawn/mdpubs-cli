/**
 * Thin mdpubs API client. Auth via X-API-Key. Multipart for create/update so
 * local assets ride along as files[] parts (filename = in-note path), matching
 * how the API maps uploads into imageMap.
 */
import {basename} from 'path'
import type {LocalAsset} from './assets'
import type {CliConfig} from './config'

export interface NoteResponse {
	// Internal autoincrement id. Enumerable — never use it in a public URL.
	id: number
	// Unguessable public identifier (nanoid). This is what gets stamped into files
	// and used to build public URLs. Optional only to tolerate an older API build.
	publicId?: string
	title: string
	fileExtension?: string
	file_extension?: string
	updatedAt?: string
	isPrivate?: boolean
	[k: string]: unknown
}

export class ApiError extends Error {
	status: number
	constructor(message: string, status: number) {
		super(message)
		this.status = status
	}
}

function authHeaders(cfg: CliConfig): Record<string, string> {
	if (!cfg.apiKey) {
		throw new ApiError(
			'No API key. Set MDPUBS_API_KEY, run `mdpubs login`, or pass --api-key.',
			401,
		)
	}
	return {'X-API-Key': cfg.apiKey}
}

async function asError(res: Response): Promise<ApiError> {
	let msg = `${res.status} ${res.statusText}`
	try {
		const body = (await res.json()) as {error?: string}
		if (body?.error) msg = body.error
	} catch {
		/* non-JSON body */
	}
	return new ApiError(msg, res.status)
}

async function buildForm(
	title: string,
	content: string,
	fileExtension: string,
	assets: LocalAsset[],
	opts: {isPrivate?: boolean; tags?: string[]},
): Promise<FormData> {
	const form = new FormData()
	form.set('title', title)
	form.set('content', content)
	form.set('file_extension', fileExtension)
	if (opts.isPrivate !== undefined) form.set('isPrivate', String(opts.isPrivate))
	if (opts.tags && opts.tags.length) form.set('tags', JSON.stringify(opts.tags))

	for (const asset of assets) {
		const data = await Bun.file(asset.absPath).arrayBuffer()
		// The part name must be files[]; the filename carries the in-note path so the
		// server uses it as the imageMap key.
		form.append('files[]', new File([data], asset.ref || basename(asset.absPath)))
	}
	return form
}

export async function createNote(
	cfg: CliConfig,
	args: {
		title: string
		content: string
		fileExtension: string
		assets: LocalAsset[]
		isPrivate?: boolean
		tags?: string[]
	},
): Promise<NoteResponse> {
	const form = await buildForm(
		args.title,
		args.content,
		args.fileExtension,
		args.assets,
		{isPrivate: args.isPrivate, tags: args.tags},
	)
	const res = await fetch(`${cfg.apiUrl}/notes`, {
		method: 'POST',
		headers: authHeaders(cfg),
		body: form,
	})
	if (!res.ok) throw await asError(res)
	return (await res.json()) as NoteResponse
}

export async function updateNote(
	cfg: CliConfig,
	// publicId (string) going forward; number tolerated for legacy files until re-stamped.
	id: string | number,
	args: {
		title: string
		content: string
		fileExtension: string
		assets: LocalAsset[]
		isPrivate?: boolean
		tags?: string[]
	},
): Promise<NoteResponse> {
	const form = await buildForm(
		args.title,
		args.content,
		args.fileExtension,
		args.assets,
		{isPrivate: args.isPrivate, tags: args.tags},
	)
	const res = await fetch(`${cfg.apiUrl}/notes/${id}`, {
		method: 'PUT',
		headers: authHeaders(cfg),
		body: form,
	})
	if (!res.ok) throw await asError(res)
	return (await res.json()) as NoteResponse
}

export async function listNotes(cfg: CliConfig): Promise<NoteResponse[]> {
	const res = await fetch(`${cfg.apiUrl}/notes`, {headers: authHeaders(cfg)})
	if (!res.ok) throw await asError(res)
	const body = await res.json()
	// API may return an array or {notes: [...]}; handle both.
	return Array.isArray(body) ? body : (body.notes ?? [])
}

export async function deleteNote(cfg: CliConfig, id: string | number): Promise<void> {
	const res = await fetch(`${cfg.apiUrl}/notes/${id}`, {
		method: 'DELETE',
		headers: authHeaders(cfg),
	})
	if (!res.ok) throw await asError(res)
}

export interface SignSigner {
	name: string
	email: string
	label?: string
	index: number
	signed: boolean
	signedAt: number | null
	isTurn: boolean
	open?: boolean
	fields?: Record<string, string> | null
}

export interface SignState {
	enabled: boolean
	order: 'sequential' | 'parallel'
	signers: SignSigner[]
	complete: boolean
	started: boolean
	contentMatches?: boolean
}

export async function getSignState(cfg: CliConfig, id: string): Promise<SignState> {
	const res = await fetch(`${cfg.apiUrl}/notes/${id}/sign`, {headers: authHeaders(cfg)})
	if (!res.ok) throw await asError(res)
	return (await res.json()) as SignState
}

/** Clear one slot's signature, or every signature when `signerIndex` is undefined. */
export async function clearSignatures(
	cfg: CliConfig,
	id: string,
	args: {signerIndex?: number; reason: string},
): Promise<{voided: number; state: SignState}> {
	const q = new URLSearchParams({reason: args.reason})
	if (args.signerIndex !== undefined) q.set('signerIndex', String(args.signerIndex))
	const res = await fetch(`${cfg.apiUrl}/notes/${id}/sign?${q}`, {
		method: 'DELETE',
		headers: authHeaders(cfg),
	})
	if (!res.ok) throw await asError(res)
	return (await res.json()) as {voided: number; state: SignState}
}

export interface Comment {
	id: string
	parentId: string | null
	anchor: {text?: string; quote?: string; heading?: string} | null
	body: string
	authorName: string
	byOwner: boolean
	authorEmail?: string | null
	viewerId?: string | null
	noteVersion: number | null
	resolvedAt: number | null
	createdAt: number
}

async function call<T>(cfg: CliConfig, path: string, init: RequestInit = {}): Promise<T> {
	const res = await fetch(`${cfg.apiUrl}${path}`, {
		...init,
		headers: {...authHeaders(cfg), 'content-type': 'application/json', ...(init.headers ?? {})},
	})
	if (!res.ok) throw await asError(res)
	return (await res.json()) as T
}

/** Every comment on a note. With your key you also see comments made through an embed. */
export async function listComments(
	cfg: CliConfig,
	id: string,
): Promise<{enabled: boolean; comments: Comment[]}> {
	return call(cfg, `/notes/${id}/comments`)
}

export async function replyToComment(
	cfg: CliConfig,
	id: string,
	commentId: string,
	body: string,
): Promise<Comment> {
	return call(cfg, `/notes/${id}/comments`, {
		method: 'POST',
		body: JSON.stringify({body, parentId: commentId}),
	})
}

export async function resolveComment(
	cfg: CliConfig,
	id: string,
	commentId: string,
	resolved: boolean,
): Promise<void> {
	await call(cfg, `/notes/${id}/comments/${commentId}`, {
		method: 'PATCH',
		body: JSON.stringify({resolved}),
	})
}

export interface Webhook {
	id: string
	url: string
	events: string[]
	tag: string | null
	lastStatus: number | null
	lastError: string | null
	lastAt: number | null
	secret?: string
}

/** Your personal hooks, or a company's (by its slug) when `company` is given. */
const hooksPath = (company?: string) =>
	company ? `/orgs/${encodeURIComponent(company)}/webhooks` : '/webhooks'

export const listWebhooks = (cfg: CliConfig, company?: string) =>
	call<{webhooks: Webhook[]; events: string[]}>(cfg, hooksPath(company))

export const addWebhook = (
	cfg: CliConfig,
	args: {url: string; events?: string[]; tag?: string},
	company?: string,
) => call<Webhook>(cfg, hooksPath(company), {method: 'POST', body: JSON.stringify(args)})

export const removeWebhook = (cfg: CliConfig, hookId: string, company?: string) =>
	call<{ok: true}>(cfg, `${hooksPath(company)}/${hookId}`, {method: 'DELETE'})

export const pingWebhook = (cfg: CliConfig, hookId: string, company?: string) =>
	call<{ok: boolean; status: number | null; error: string | null}>(
		cfg,
		`${hooksPath(company)}/${hookId}/ping`,
		{method: 'POST'},
	)
