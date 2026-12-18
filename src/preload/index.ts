import { contextBridge, ipcRenderer, webUtils } from 'electron'
import type { Tone } from '../shared/grade'
import type { Attachment, Character, Chat, ChatEvent, ChatHit, ClipRange, EditProject, Episode, GenerateRequest, GradeRequest, Look, MediaKind, Message, Project, ProjectRender, Ref, RenderRequest, ReviewIssue, Scene, SendRequest, Series, ShotPlan, Settings, Style, Task, TextStyle, UsageRow } from '../shared/types'

type Voice = { id: string; name: string; about: string; premade?: boolean }

const on = <T>(channel: string) => (cb: (v: T) => void) => {
  const handler = (_e: unknown, v: T) => cb(v)
  ipcRenderer.on(channel, handler)
  return () => void ipcRenderer.removeListener(channel, handler)
}

const api = {
  settings: (): Promise<Settings> => ipcRenderer.invoke('settings:get'),
  saveSettings: (s: { apiKey?: string; elevenKey?: string; claudeKey?: string | null; about?: string; model?: string; agentBudget?: number }): Promise<Settings> => ipcRenderer.invoke('settings:set', s),
  elevenVoices: (): Promise<Voice[]> => ipcRenderer.invoke('eleven:voices'),
  refreshVoices: (): Promise<Voice[]> => ipcRenderer.invoke('eleven:refresh'),
  addVoice: (text: string): Promise<{ voice: Voice; list: Voice[] }> => ipcRenderer.invoke('eleven:add', text),
  credits: (): Promise<number> => ipcRenderer.invoke('credits'),
  copy: (text: string): Promise<void> => ipcRenderer.invoke('clipboard:write', text),
  usage: (): Promise<UsageRow[]> => ipcRenderer.invoke('usage'),

  chats: (): Promise<Chat[]> => ipcRenderer.invoke('chats:list'),
  searchChats: (q: string): Promise<ChatHit[]> => ipcRenderer.invoke('chats:search', q),
  messages: (chatId: string): Promise<Message[]> => ipcRenderer.invoke('chats:messages', chatId),
  renameChat: (id: string, title: string): Promise<void> => ipcRenderer.invoke('chats:rename', id, title),
  deleteChat: (id: string): Promise<void> => ipcRenderer.invoke('chats:delete', id),
  pinChat: (id: string, on: boolean): Promise<void> => ipcRenderer.invoke('chats:pin', id, on),
  moveChat: (id: string, projectId: string | null): Promise<void> => ipcRenderer.invoke('chats:move', id, projectId),
  exportChat: (id: string): Promise<void> => ipcRenderer.invoke('chats:export', id),
  projects: (): Promise<Project[]> => ipcRenderer.invoke('projects:list'),
  saveProject: (p: Partial<Project>): Promise<Project> => ipcRenderer.invoke('projects:save', p),
  deleteProject: (id: string): Promise<void> => ipcRenderer.invoke('projects:delete', id),
  series: (): Promise<Series[]> => ipcRenderer.invoke('series:list'),
  saveSeries: (s: Series): Promise<void> => ipcRenderer.invoke('series:save', s),
  deleteSeries: (id: string): Promise<void> => ipcRenderer.invoke('series:delete', id),
  deletedSeries: (): Promise<{ series: Series; deletedAt: number }[]> => ipcRenderer.invoke('series:deleted'),
  restoreSeries: (id: string): Promise<void> => ipcRenderer.invoke('series:restore', id),
  writeSeries: (idea: string, episodes: number, seconds: number, cast: string[], style?: { text?: string; refs?: Attachment[] }, elements?: string[]): Promise<{ series: Series; created: Character[] }> =>
    ipcRenderer.invoke('series:write', idea, episodes, seconds, cast, style, elements),
  writeAds: (product: { description: string; photos: Attachment[]; id?: string }, ads: number, seconds: number, cast: string[], elements: string[], viral?: boolean, videoModel?: string): Promise<{ series: Series; created: Character[] }> =>
    ipcRenderer.invoke('ads:write', product, ads, seconds, cast, elements, viral, videoModel),
  planAds: (s: Series, count: number): Promise<{ episodes: Episode[]; created: Character[] }> => ipcRenderer.invoke('ads:plan', s, count),
  writeScript: (s: Series, index: number): Promise<{ beats: string; scenes: Scene[]; by: string; format?: string; created?: Character[]; textHooks?: string[] }> => ipcRenderer.invoke('series:script', s, index),
  directScript: (s: Series, index: number, scenes: Scene[]): Promise<{ plans: (ShotPlan | undefined)[]; by: string; failed: number }> => ipcRenderer.invoke('series:direct', s, index, scenes),
  improveScene: (s: Series, index: number, scenes: Scene[], at: number, note = ''): Promise<{ scene: Scene; by: string }> => ipcRenderer.invoke('series:improveScene', s, index, scenes, at, note),
  reviewScript: (s: Series, index: number, scenes: Scene[], writtenBy?: string): Promise<{ verdict: 'ready' | 'fix'; summary: string; issues: ReviewIssue[]; by: string }> =>
    ipcRenderer.invoke('series:review', s, index, scenes, writtenBy),
  reviseScript: (s: Series, index: number, scenes: Scene[], change: string): Promise<Scene[]> => ipcRenderer.invoke('series:revise', s, index, scenes, change),
  writeRecap: (s: Series, index: number): Promise<{ recap: string; continuity: string }> => ipcRenderer.invoke('series:recap', s, index),
  improveSummary: (s: Series, index: number, text: string): Promise<string> => ipcRenderer.invoke('series:improve', s, index, text),
  render: (req: RenderRequest): Promise<string> => ipcRenderer.invoke('series:render', req),
  characters: (): Promise<Character[]> => ipcRenderer.invoke('characters:list'),
  saveCharacter: (c: Character): Promise<void> => ipcRenderer.invoke('characters:save', c),
  deleteCharacter: (id: string): Promise<void> => ipcRenderer.invoke('characters:delete', id),
  mediaSeconds: (file: string | Ref): Promise<number> => ipcRenderer.invoke('media:seconds', file),
  voiceTrack: (video: string, voices: { file: string; at: number }[]): Promise<string> => ipcRenderer.invoke('series:voiceTrack', video, voices),
  thumb: (ref: Ref): Promise<Ref> => ipcRenderer.invoke('media:thumb', ref),
  edits: (): Promise<EditProject[]> => ipcRenderer.invoke('edits:list'),
  saveEdit: (p: EditProject): Promise<void> => ipcRenderer.invoke('edits:save', p),
  deleteEdit: (id: string): Promise<void> => ipcRenderer.invoke('edits:delete', id),
  renderEdit: (req: ProjectRender): Promise<string> => ipcRenderer.invoke('edits:render', req),
  wordsIn: (ref: Ref, from: number, to: number): Promise<{ text: string; start: number; end: number }[]> => ipcRenderer.invoke('edits:words', ref, from, to),
  waveform: (ref: Ref): Promise<Uint8Array> => ipcRenderer.invoke('edits:waveform', ref),
  extractSound: (ref: Ref): Promise<{ ref: Ref; seconds: number }> => ipcRenderer.invoke('edits:extractSound', ref),
  proxy: (ref: Ref): Promise<Ref | null> => ipcRenderer.invoke('edits:proxy', ref),
  versions: (id: string): Promise<{ id: string; at: number; label: string }[]> => ipcRenderer.invoke('edits:versions', id),
  version: (id: string): Promise<EditProject | null> => ipcRenderer.invoke('edits:version', id),
  saveVersion: (p: EditProject, label: string): Promise<void> => ipcRenderer.invoke('edits:saveVersion', p, label),
  sounds: (): Promise<{ id: string; label: string; pack: boolean }[]> => ipcRenderer.invoke('edits:sounds'),
  memes: (): Promise<{ id: string; label: string }[]> => ipcRenderer.invoke('edits:memes'),
  sound: (name: string): Promise<Ref> => ipcRenderer.invoke('edits:sound', name),
  cover: (file: string, t: number): Promise<Ref> => ipcRenderer.invoke('edits:cover', file, t),
  send: (req: SendRequest): Promise<void> => ipcRenderer.invoke('chat:send', req),
  regenerate: (chatId: string, model: string, thinking: boolean, agent: boolean): Promise<void> =>
    ipcRenderer.invoke('chat:regenerate', chatId, model, thinking, agent),
  stop: (chatId: string): Promise<void> => ipcRenderer.invoke('chat:stop', chatId),
  runCall: (messageId: string, callId: string): Promise<void> => ipcRenderer.invoke('chat:runCall', messageId, callId),
  cancelCall: (messageId: string, callId: string): Promise<void> => ipcRenderer.invoke('chat:cancelCall', messageId, callId),

  saveFile: (name: string, mime: string, bytes: Uint8Array): Promise<Attachment> => ipcRenderer.invoke('files:save', name, mime, bytes),
  // A picked or dropped file's place on disk, and a video imported from there (converted if it's D-Log and a LUT is set).
  pathOf: (file: File): string => webUtils.getPathForFile(file),
  importVideo: (path: string): Promise<Attachment> => ipcRenderer.invoke('footage:import', path),
  // The D-Log LUT: a .cube file's name and text, or null to remove it.
  setLut: (name: string | null, text?: string): Promise<Settings> => ipcRenderer.invoke('settings:lut', name, text),
  addLook: (name: string, text: string): Promise<string> => ipcRenderer.invoke('looks:add', name, text),
  listLooks: (): Promise<string[]> => ipcRenderer.invoke('looks:list'),
  // The log mode a clip was recorded in and the LUT that converts it, when the camera says.
  conversionFor: (ref: Ref): Promise<{ mode: string; file: string } | undefined> => ipcRenderer.invoke('looks:conversion', ref),
  measureClip: (clip: ClipRange & { conv?: string }): Promise<Tone> => ipcRenderer.invoke('looks:measure', clip),
  clipFrame: (clip: ClipRange & { conv?: string }): Promise<{ w: number; h: number; rgb: Uint8Array }> => ipcRenderer.invoke('looks:frame', clip),
  listStyles: (): Promise<Style[]> => ipcRenderer.invoke('styles:list'),
  saveStyles: (styles: Style[]): Promise<void> => ipcRenderer.invoke('styles:save', styles),
  listTextStyles: (): Promise<TextStyle[]> => ipcRenderer.invoke('textStyles:list'),
  fonts: (): Promise<string[]> => ipcRenderer.invoke('fonts:list'),
  saveTextStyles: (styles: TextStyle[]): Promise<void> => ipcRenderer.invoke('textStyles:save', styles),
  gradeWithClaude: (req: GradeRequest): Promise<{ look: Look; note: string }> => ipcRenderer.invoke('looks:claude', req),
  reveal: (ref: Ref): Promise<void> => ipcRenderer.invoke('files:reveal', ref),
  created: (files: (Ref | string)[]): Promise<(number | undefined)[]> => ipcRenderer.invoke('files:created', files),
  missing: (refs: Ref[]): Promise<string[]> => ipcRenderer.invoke('files:missing', refs),
  saveAs: (ref: Ref): Promise<void> => ipcRenderer.invoke('files:saveAs', ref),
  saveText: (name: string, text: string): Promise<void> => ipcRenderer.invoke('files:saveText', name, text),
  setFullScreen: (on: boolean): Promise<void> => ipcRenderer.invoke('window:fullScreen', on),
  openData: (): Promise<void> => ipcRenderer.invoke('files:openData'),

  tasks: (): Promise<Task[]> => ipcRenderer.invoke('tasks:list'),
  generate: (req: GenerateRequest): Promise<string[]> => ipcRenderer.invoke('tasks:generate', req),
  starTask: (id: string, on: boolean): Promise<void> => ipcRenderer.invoke('tasks:star', id, on),
  addFootage: (name: string, bytes: Uint8Array): Promise<string> => ipcRenderer.invoke('tasks:footage', name, bytes),
  enhance: (prompt: string, kind: MediaKind, modelLabel: string): Promise<string> => ipcRenderer.invoke('create:enhance', prompt, kind, modelLabel),
  transcribe: (recording: Ref): Promise<string> => ipcRenderer.invoke('audio:transcribe', recording),
  micAccess: (): Promise<boolean> => ipcRenderer.invoke('audio:micAccess'),
  removeTask: (id: string): Promise<void> => ipcRenderer.invoke('tasks:remove', id),

  onChat: on<ChatEvent>('chat:event'),
  onTasks: on<void>('tasks:changed'),
  onFocus: on<void>('focus'),
  onQuick: on<void>('quick'),
  // How far the export running now is, 0-1.
  onRenderProgress: on<number>('edits:progress'),
  onImportProgress: on<{ path: string; done: number }>('footage:progress'),
}

contextBridge.exposeInMainWorld('locco', api)
export type Api = typeof api
