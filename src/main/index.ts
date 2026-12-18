import { app, BrowserWindow, clipboard, dialog, globalShortcut, ipcMain, nativeTheme, protocol, safeStorage, session, shell, systemPreferences } from 'electron'
import { execFile } from 'node:child_process'
import { createReadStream, existsSync, realpathSync } from 'node:fs'
import { copyFile, stat, writeFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { Readable } from 'node:stream'
import { chatModel, ELEVEN_VOICES, setElevenVoices } from '../shared/models'
import type { Attachment, Character, ChatEvent, ClipRange, EditProject, GenerateRequest, GradeRequest, MediaKind, Project, ProjectRender, Ref, RenderRequest, Scene, SendRequest, Series, Settings, Style, TextStyle } from '../shared/types'
import {
  cancelCall, deleteChat, deleteProject, enhancePrompt, exportMarkdown, getMessages, listChats, listProjects, moveChat, pinChat, regenerate,
  renameChat, runCall, saveProject, searchChats, send, stopChat,
} from './chat'
import { dirs, getSetting, openDb, setSetting, usage } from './db'
import { cover, deleteProject as deleteEdit, extractSound, proxy, getVersion, listProjects as listEdits, listVersions, renderProject, saveProject as saveEdit, saveVersion, sound, listMemes, listSounds, thumb, waveform, wordsIn } from './editor'
import { cliArgs, runCli } from './cli'
import { addLook, clearLut, conversionFor, importVideo, listLooks, lutName, seedLooks, setLut } from './footage'
import { addVoice, allVoices, hasElevenKey, setElevenKey } from './eleven'
import { clipFrame, gradeWithClaude, measureClip } from './grading'
import { checkClaudeKey, hasClaudeKey, setClaudeKey } from './claude'
import { credits, setKey } from './kie'
import { createdAt, mimeOf, pathOf, saveUpload } from './media'
import {
  deleteCharacter, deletedSeries, deleteSeries, listCharacters, listSeries, mediaSeconds, render, restoreSeries, reviseScript, saveCharacter, saveSeries,
  directScript, improveScene, improveSummary, writeRecap, writeScript, planAds, reviewScript, voiceTrack, writeAds, writeSeries } from './series'
import { addFootage, generate, listTasks, removeTask, starTask, startPoller, transcribe } from './tasks'

let win: BrowserWindow | null = null
let keySource: Settings['keySource'] = null

// locco://media/<file> and locco://uploads/<file> serve local files to the window, and nothing outside those folders.
protocol.registerSchemesAsPrivileged([{ scheme: 'locco', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, corsEnabled: true } }])

const decrypt = async (b64: string) => (await safeStorage.decryptStringAsync(Buffer.from(b64, 'base64'))).result
const encrypt = async (text: string) => (await safeStorage.encryptStringAsync(text)).toString('base64')

// The ElevenLabs key and its voices. Voices load in the background so startup doesn't wait on ElevenLabs.
async function loadElevenKey() {
  const saved = getSetting('elevenKey')
  if (!saved) return
  try {
    setElevenKey(await decrypt(saved))
    void allVoices().then(setElevenVoices, () => {})
  } catch {} // Keychain refused: paste the key again in Settings.
}

async function loadClaudeKey() {
  const saved = getSetting('claudeKey')
  if (saved) try { setClaudeKey(await decrypt(saved)) } catch {} // Keychain refused: paste the key again in Settings.
}

async function loadKey() {
  const saved = getSetting('apiKey')
  if (saved) {
    try {
      setKey(await decrypt(saved))
      keySource = 'saved'
      return
    } catch {} // Keychain refused: fall through and ask again in Settings.
  }
  if (!app.isPackaged) {
    try {
      process.loadEnvFile(join(app.getAppPath(), '.env'))
    } catch {}
  }
  if (process.env.KIE_API_KEY) {
    setKey(process.env.KIE_API_KEY)
    keySource = 'env'
  }
}

const settings = (): Settings => ({
  hasKey: keySource !== null,
  keySource,
  about: getSetting('about') ?? '',
  model: chatModel(getSetting('model')).id,
  agentBudget: Number(getSetting('agentBudget')) || 2,
  hasEleven: hasElevenKey(),
  hasClaude: hasClaudeKey(),
  elevenVoices: ELEVEN_VOICES.length,
  dlogLut: lutName(),
})

function createWindow() {
  win = new BrowserWindow({
    width: 1320,
    height: 860,
    minWidth: 760,
    minHeight: 520,
    show: false,
    titleBarStyle: 'hiddenInset',
    trafficLightPosition: { x: 18, y: 18 },
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#0f0f10' : '#ffffff',
    webPreferences: { preload: join(__dirname, '../preload/index.js'), sandbox: true, contextIsolation: true },
  })
  win.once('ready-to-show', () => win?.show())
  win.on('closed', () => (win = null))
  win.on('focus', () => win?.webContents.send('focus'))
  // Links open in your browser, never inside the app.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/.test(url)) void shell.openExternal(url)
    return { action: 'deny' }
  })
  win.webContents.on('will-navigate', (e, url) => {
    if (url === win?.webContents.getURL()) return
    e.preventDefault()
    if (/^https?:/.test(url)) void shell.openExternal(url)
  })
  if (process.env.ELECTRON_RENDERER_URL) void win.loadURL(process.env.ELECTRON_RENDERER_URL)
  else void win.loadFile(join(__dirname, '../renderer/index.html'))
}

const emit = (e: ChatEvent) => win?.webContents.send('chat:event', e)

app.whenReady().then(async () => {
  openDb(app.getPath('userData'))
  seedLooks()
  await loadKey()
  await loadElevenKey()
  await loadClaudeKey()

  protocol.handle('locco', async (req) => {
    const { host, pathname } = new URL(req.url)
    if (host !== 'media' && host !== 'uploads' && host !== 'luts') return new Response('Not found', { status: 404 })
    const path = join(dirs[host], basename(decodeURIComponent(pathname)))
    const size = await stat(path).then((s) => s.size, () => -1)
    if (size < 0) return new Response('Not found', { status: 404 })
    // Open to the app's own page (CORS), so the preview can grade video and pictures on the graphics card (WebGL won't read
    // media from another origin without it).
    const headers = { 'Content-Type': mimeOf(path), 'Accept-Ranges': 'bytes', 'Access-Control-Allow-Origin': '*' }
    // Video players ask for byte ranges to seek; answer them with 206 Partial Content.
    const range = /bytes=(\d*)-(\d*)/.exec(req.headers.get('range') ?? '')
    if (!range || (!range[1] && !range[2]))
      return new Response(Readable.toWeb(createReadStream(path)) as ReadableStream, { headers: { ...headers, 'Content-Length': String(size) } })
    const start = range[1] ? Number(range[1]) : Math.max(0, size - Number(range[2]))
    const end = range[1] && range[2] ? Math.min(Number(range[2]), size - 1) : size - 1
    if (start > end) return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${size}` } })
    return new Response(Readable.toWeb(createReadStream(path, { start, end })) as ReadableStream, {
      status: 206,
      headers: { ...headers, 'Content-Length': String(end - start + 1), 'Content-Range': `bytes ${start}-${end}/${size}` },
    })
  })

  ipcMain.handle('settings:get', settings)
  ipcMain.handle('settings:set', async (_e, s: { apiKey?: string; elevenKey?: string; claudeKey?: string | null; about?: string; model?: string; agentBudget?: number }) => {
    if (s.elevenKey?.trim()) {
      const k = s.elevenKey.trim()
      const list = await allVoices(k) // throws a readable error if ElevenLabs refuses the key, before anything is saved
      setElevenKey(k)
      setElevenVoices(list)
      setSetting('elevenKey', await encrypt(k))
    }
    if (s.claudeKey === null) (setClaudeKey(''), setSetting('claudeKey', ''))
    else if (s.claudeKey?.trim()) {
      await checkClaudeKey(s.claudeKey)
      setClaudeKey(s.claudeKey)
      setSetting('claudeKey', await encrypt(s.claudeKey.trim()))
    }
    if (s.apiKey !== undefined) {
      const k = s.apiKey.trim()
      setKey(k)
      await credits() // throws a readable error if the key is wrong, before anything is saved
      setSetting('apiKey', await encrypt(k))
      keySource = 'saved'
    }
    if (s.about !== undefined) setSetting('about', s.about)
    if (s.model !== undefined) setSetting('model', s.model)
    if (s.agentBudget !== undefined && s.agentBudget > 0) setSetting('agentBudget', String(s.agentBudget))
    return settings()
  })
  ipcMain.handle('credits', () => credits())
  ipcMain.handle('clipboard:write', (_e, text: string) => clipboard.writeText(String(text)))
  ipcMain.handle('eleven:voices', () => ELEVEN_VOICES)
  ipcMain.handle('eleven:refresh', async () => (setElevenVoices(await allVoices()), ELEVEN_VOICES))
  ipcMain.handle('eleven:add', async (_e, text: string) => {
    const voice = await addVoice(text)
    setElevenVoices(await allVoices())
    return { voice, list: ELEVEN_VOICES }
  })
  ipcMain.handle('usage', () => usage())

  ipcMain.handle('chats:list', listChats)
  ipcMain.handle('chats:search', (_e, q: string) => searchChats(q))
  ipcMain.handle('chats:messages', (_e, id: string) => getMessages(id))
  ipcMain.handle('chats:rename', (_e, id: string, title: string) => void renameChat(id, title))
  ipcMain.handle('chats:delete', (_e, id: string) => void deleteChat(id))
  ipcMain.handle('chats:pin', (_e, id: string, on: boolean) => void pinChat(id, on))
  ipcMain.handle('chats:move', (_e, id: string, projectId: string | null) => void moveChat(id, projectId))
  ipcMain.handle('chats:export', async (_e, id: string) => {
    if (!win) return
    const { title, markdown } = exportMarkdown(id)
    const name = title.replace(/[/\\:*?"<>|]+/g, ' ').trim().slice(0, 80) || 'Chat'
    const { canceled, filePath } = await dialog.showSaveDialog(win, { defaultPath: join(app.getPath('downloads'), `${name}.md`) })
    if (!canceled && filePath) await writeFile(filePath, markdown)
  })
  ipcMain.handle('projects:list', listProjects)
  ipcMain.handle('projects:save', (_e, p: Partial<Project>) => saveProject(p))
  ipcMain.handle('projects:delete', (_e, id: string) => deleteProject(id))
  ipcMain.handle('series:list', listSeries)
  ipcMain.handle('series:save', (_e, s: Series) => saveSeries(s))
  ipcMain.handle('series:delete', (_e, id: string) => deleteSeries(id))
  ipcMain.handle('series:deleted', deletedSeries)
  ipcMain.handle('series:restore', (_e, id: string) => restoreSeries(id))
  ipcMain.handle('series:write', (_e, idea: string, episodes: number, seconds: number, cast: string[], style?: { text?: string; refs?: Attachment[] }, elements?: string[]) =>
    writeSeries(idea, episodes, seconds, cast, style, elements))
  ipcMain.handle('ads:write', (_e, product: { description: string; photos: Attachment[]; id?: string }, ads: number, seconds: number, cast: string[], elements: string[], viral?: boolean, videoModel?: string) =>
    writeAds(product, ads, seconds, cast, elements, viral, videoModel))
  ipcMain.handle('ads:plan', (_e, s: Series, count: number) => planAds(s, count))
  ipcMain.handle('series:script', (_e, s: Series, index: number) => writeScript(s, index))
  ipcMain.handle('series:direct', (_e, s: Series, index: number, scenes: Scene[]) => directScript(s, index, scenes))
  ipcMain.handle('series:improveScene', (_e, s: Series, index: number, scenes: Scene[], at: number, note: string) => improveScene(s, index, scenes, at, note))
  ipcMain.handle('series:review', (_e, s: Series, index: number, scenes: Scene[], writtenBy?: string) => reviewScript(s, index, scenes, writtenBy))
  ipcMain.handle('series:revise', (_e, s: Series, index: number, scenes: Scene[], change: string) => reviseScript(s, index, scenes, change))
  ipcMain.handle('series:recap', (_e, s: Series, index: number) => writeRecap(s, index))
  ipcMain.handle('series:improve', (_e, s: Series, index: number, text: string) => improveSummary(s, index, text))
  ipcMain.handle('series:render', (_e, req: RenderRequest) => render(req))
  ipcMain.handle('characters:list', listCharacters)
  ipcMain.handle('characters:save', (_e, c: Character) => saveCharacter(c))
  ipcMain.handle('characters:delete', (_e, id: string) => deleteCharacter(id))
  ipcMain.handle('media:seconds', (_e, file: string | Ref) => mediaSeconds(file))
  ipcMain.handle('series:voiceTrack', (_e, video: string, voices: { file: string; at: number }[]) => voiceTrack(video, voices))
  ipcMain.handle('media:thumb', (_e, ref: Ref) => thumb(ref))
  ipcMain.handle('edits:list', listEdits)
  ipcMain.handle('edits:save', (_e, p: EditProject) => saveEdit(p))
  ipcMain.handle('edits:delete', (_e, id: string) => deleteEdit(id))
  ipcMain.handle('edits:render', (e, req: ProjectRender) => renderProject(req, (done) => e.sender.send('edits:progress', done)))
  ipcMain.handle('edits:words', (_e, ref: Ref, from: number, to: number) => wordsIn(ref, from, to))
  ipcMain.handle('edits:waveform', (_e, ref: Ref) => waveform(ref))
  ipcMain.handle('edits:extractSound', (_e, ref: Ref) => extractSound(ref))
  ipcMain.handle('edits:proxy', (_e, ref: Ref) => proxy(ref))
  ipcMain.handle('edits:versions', (_e, id: string) => listVersions(id))
  ipcMain.handle('edits:version', (_e, id: string) => getVersion(id))
  ipcMain.handle('edits:saveVersion', (_e, p: EditProject, label: string) => saveVersion(p, label))
  ipcMain.handle('edits:sounds', () => listSounds())
  ipcMain.handle('edits:memes', () => listMemes())
  ipcMain.handle('edits:sound', (_e, name: string) => sound(name))
  ipcMain.handle('edits:cover', (_e, file: string, t: number) => cover(file, t))
  ipcMain.handle('chat:send', (_e, req: SendRequest) => send(req, emit))
  ipcMain.handle('chat:regenerate', (_e, id: string, model: string, thinking: boolean, agent: boolean) => regenerate(id, model, thinking, agent, emit))
  ipcMain.handle('chat:stop', (_e, id: string) => void stopChat(id))
  ipcMain.handle('chat:runCall', (_e, messageId: string, callId: string) => runCall(messageId, callId))
  ipcMain.handle('chat:cancelCall', (_e, messageId: string, callId: string) => cancelCall(messageId, callId))

  ipcMain.handle('files:save', (_e, name: string, mime: string, bytes: Uint8Array) => saveUpload(name, mime, bytes))
  // Videos come in by path (camera files are too big to pass around); D-Log ones are converted, with progress.
  ipcMain.handle('footage:import', (e, path: string) => importVideo(path, (done) => e.sender.send('footage:progress', { path, done })))
  ipcMain.handle('looks:add', (_e, name: string, text: string) => addLook(name, text))
  ipcMain.handle('looks:list', () => listLooks())
  ipcMain.handle('looks:conversion', (_e, ref: Ref) => conversionFor(ref))
  ipcMain.handle('looks:frame', (_e, clip: ClipRange & { conv?: string }) => clipFrame(clip))
  ipcMain.handle('styles:list', () => JSON.parse(getSetting('styles') || '[]') as Style[])
  ipcMain.handle('styles:save', (_e, styles: Style[]) => void setSetting('styles', JSON.stringify(styles)))
  // The font families installed on this Mac, from its font manager (half a second; system_profiler takes seven), asked
  // once a launch. Ones whose name starts with a dot are the system's hidden ones.
  let fonts: Promise<string[]> | undefined
  ipcMain.handle('fonts:list', () => (fonts ??= new Promise<string[]>((done) => execFile('osascript', ['-l', 'JavaScript', '-e',
    'ObjC.import("AppKit"); ObjC.deepUnwrap($.NSFontManager.sharedFontManager.availableFontFamilies).join("\\n")'],
    (e, out) => done(e ? [] : out.split('\n').map((f) => f.trim()).filter((f) => f && !f.startsWith('.')).sort((a, b) => a.localeCompare(b)))))))
  ipcMain.handle('textStyles:list', () => JSON.parse(getSetting('textStyles') || '[]') as TextStyle[])
  ipcMain.handle('textStyles:save', (_e, styles: TextStyle[]) => void setSetting('textStyles', JSON.stringify(styles)))
  ipcMain.handle('looks:measure', (_e, clip: ClipRange & { conv?: string }) => measureClip(clip))
  ipcMain.handle('looks:claude', (_e, req: GradeRequest) => gradeWithClaude(req))
  ipcMain.handle('settings:lut', async (_e, name: string | null, text?: string) => (name ? await setLut(name, text ?? '') : await clearLut(), settings()))
  ipcMain.handle('files:reveal', (_e, ref: Ref) => shell.showItemInFolder(existsSync(pathOf(ref)) ? realpathSync(pathOf(ref)) : pathOf(ref)))
  // When files were made on disk: one picked on the Mac (by path), or Locco's own.
  ipcMain.handle('files:created', (_e, files: (Ref | string)[]) => Promise.all(files.map((f) => createdAt(typeof f === 'string' ? f : pathOf(f)))))
  // Which of these files are gone (moved to the Trash, or on a drive that isn't connected), as kind/file.
  ipcMain.handle('files:missing', (_e, refs: Ref[]) => refs.filter((r) => !existsSync(pathOf(r))).map((r) => `${r.kind}/${r.file}`))
  ipcMain.handle('window:fullScreen', (_e, on: boolean) => win?.setFullScreen(on))
  // A text file the user saves where they like (an edit's captions as .srt).
  ipcMain.handle('files:saveText', async (_e, name: string, text: string) => {
    if (!win) return
    const { canceled, filePath } = await dialog.showSaveDialog(win, { defaultPath: join(app.getPath('downloads'), name.replace(/[/\\:*?"<>|]+/g, ' ').trim()) })
    if (!canceled && filePath) await writeFile(filePath, text)
  })
  ipcMain.handle('files:saveAs', async (_e, ref: Ref) => {
    if (!win) return
    const { canceled, filePath } = await dialog.showSaveDialog(win, { defaultPath: join(app.getPath('downloads'), ref.file) })
    if (!canceled && filePath) await copyFile(pathOf(ref), filePath)
  })
  ipcMain.handle('files:openData', () => shell.openPath(dirs.root))

  ipcMain.handle('tasks:list', listTasks)
  ipcMain.handle('tasks:generate', (_e, req: GenerateRequest) => generate(req))
  ipcMain.handle('tasks:star', (_e, id: string, on: boolean) => starTask(id, on))
  ipcMain.handle('tasks:footage', (_e, name: string, bytes: Uint8Array) => addFootage(name, bytes))
  ipcMain.handle('create:enhance', (_e, prompt: string, kind: MediaKind, modelLabel: string) => enhancePrompt(prompt, kind, modelLabel))
  ipcMain.handle('audio:transcribe', (_e, recording: Ref) => transcribe(recording))
  // The microphone is only used while you hold dictation open; macOS asks once.
  ipcMain.handle('audio:micAccess', () => (process.platform === 'darwin' ? systemPreferences.askForMediaAccess('microphone') : true))
  const audioOnly = (types?: string[]) => !!types?.length && types.every((t) => t === 'audio')
  session.defaultSession.setPermissionRequestHandler((_wc, permission, cb, details) =>
    cb(permission === 'media' && audioOnly((details as { mediaTypes?: string[] }).mediaTypes)))
  session.defaultSession.setPermissionCheckHandler((_wc, permission) => permission === 'media')
  ipcMain.handle('tasks:remove', (_e, id: string) => removeTask(id))

  const cli = cliArgs()
  if (cli) return void runCli(cli)
  createWindow()
  // ⌥Space from anywhere: bring locco up with a fresh chat, or hide it again.
  // ponytail: fails quietly if another app (ChatGPT, Raycast) owns ⌥Space; make it a setting if that bites.
  globalShortcut.register('Alt+Space', () => {
    if (win?.isFocused()) return app.hide()
    if (!win) return createWindow()
    win.show()
    win.focus()
    win.webContents.send('quick')
  })
  startPoller(() => win?.webContents.send('tasks:changed'))
  app.on('activate', () => BrowserWindow.getAllWindows().length === 0 && createWindow())
})

app.on('will-quit', () => globalShortcut.unregisterAll())
app.on('window-all-closed', () => process.platform !== 'darwin' && app.quit())
