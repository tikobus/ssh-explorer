// Minimal i18n for the renderer: English + Simplified Chinese.
// Plain ES module - no dependencies, no build step. The chosen language is
// persisted in localStorage and otherwise follows the browser preference.

export const LANGS = [
  { code: 'en', label: 'English' },
  { code: 'zh', label: '中文' },
]

const EN = {
  // static shell ------------------------------------------------------------
  'app.title': 'SSH Explorer',
  'sidebar.addTitle': 'New connection (Ctrl+N)',
  'sidebar.search': 'Search hosts…',
  'sidebar.listAria': 'SSH hosts',
  'sidebar.reload': 'Reload config',
  'sidebar.reloadTitle': 'Re-read ssh config from disk',
  'sidebar.language': 'Language',
  'sidebar.theme': 'Theme',
  'sidebar.themeAria': 'Colour theme',
  'sidebar.mode': 'Appearance',
  'sidebar.modeAria': 'Light, dark or follow the system',
  'sidebar.modeLight': 'Light',
  'sidebar.modeLightTitle': 'Always use a light palette',
  'sidebar.modeDark': 'Dark',
  'sidebar.modeDarkTitle': 'Always use a dark palette',
  'sidebar.modeAuto': 'Auto',
  'sidebar.modeAutoTitle': 'Follow the system light/dark setting',
  'sidebar.effects': 'Effects',
  'sidebar.fxGradient': 'Gradient',
  'sidebar.fxGradientTitle': 'Animated colour gradient behind the window',
  'sidebar.fxGlass': 'Glass',
  'sidebar.fxGlassTitle': 'Frosted-glass panels that blur what is behind them',
  'conn.notConnected': 'Not connected',
  'actions.up': '↑ Up',
  'actions.upTitle': 'Parent directory (Alt+Up)',
  'actions.refreshTitle': 'Refresh (F5)',
  'actions.newFolder': '+ Folder',
  'actions.newFolderTitle': 'New folder (Ctrl+Shift+N)',
  'actions.upload': '⇪ Upload',
  'actions.uploadTitle': 'Upload files',
  'actions.hidden': 'Hidden',
  'actions.hiddenTitle': 'Show dot files',
  'actions.disconnect': 'Disconnect',
  'actions.disconnectTitle': 'Disconnect',
  'path.aria': 'Current path',
  'table.name': 'Name',
  'table.size': 'Size',
  'table.time': 'Modified',
  'table.perm': 'Permissions',
  'empty.title': 'Pick a host to begin',
  'empty.text':
    'Hosts are read from your local ~/.ssh/config and log in silently with your ssh-agent and existing keys.',
  'empty.add': 'Add a connection',
  'drop.overlay': 'Drop files to upload',

  // hosts -------------------------------------------------------------------
  'hosts.meta': '{count} hosts · {knownHosts}',
  'hosts.metaOne': '{count} host · {knownHosts}',
  'hosts.noKnownHosts': 'no known_hosts',
  'hosts.noMatchTitle': 'no matching host',
  'hosts.emptyTitle': 'no hosts found',
  'hosts.noMatchText': 'Try a different search term.',
  'hosts.emptyText': 'Add a Host block to {path}, or create a connection here.',
  'hosts.sectionSaved': 'Saved in SSH Explorer',
  'hosts.sectionConfig': 'From ssh config',
  'hosts.connecting': 'connecting…',
  'hosts.connected': 'connected',
  'hosts.badgeJump': 'jump',
  'hosts.badgeSaved': 'saved',
  'hosts.removeTitle': 'Remove saved connection',
  'hosts.removeConfirmTitle': 'Remove connection',
  'hosts.removeConfirmBody': 'Remove "{alias}" from SSH Explorer? Your ~/.ssh/config is untouched.',
  'hosts.removeAction': 'Remove',
  'hosts.removed': 'Removed {alias}',
  'hosts.readError': 'Cannot read hosts: {error}',
  'hosts.connectError': 'Cannot connect to {alias}: {error}',
  'hosts.reloaded': 'ssh config reloaded',
  'hosts.reconnected': 'Reconnected to {alias}',
  'hosts.silentFailed': 'Silent login to {alias} failed: {error}',
  'hosts.defaultUser': 'user',

  // connection --------------------------------------------------------------
  'conn.authenticated': 'authenticated',
  'conn.authLabel': 'auth',
  'conn.connectedAt': 'connected {time}',
  'conn.targetTitle': '{alias} → {target}\nconnected {time}\nauth: {auth}',
  'session.listError': 'Cannot list {path}: {error}',

  // transfers ---------------------------------------------------------------
  'transfer.uploading': 'uploading',
  'transfer.download': 'download',
  'transfer.starting': 'starting…',
  'transfer.uploadingEllipsis': 'uploading…',
  'transfer.downloadingEllipsis': 'downloading…',
  'transfer.failed': 'failed',
  'transfer.done': 'done',

  // common ----------------------------------------------------------------
  'common.cancel': 'Cancel',
  'common.close': 'Close',
  'common.save': 'Save',
  'common.saving': 'Saving…',
  'common.download': 'Download',
  'common.copyPath': 'Copy path',
  'common.copied': 'Copied',
  'common.delete': 'Delete',
  'common.remove': 'Remove',
  'common.create': 'Create',
  'dialog.ok': 'OK',

  // host form ---------------------------------------------------------------
  'hostForm.titleNew': 'New connection',
  'hostForm.titleEdit': 'Edit {alias}',
  'hostForm.subtitle': 'stored outside ~/.ssh/config',
  'hostForm.alias': 'Alias',
  'hostForm.aliasHint': 'How this host shows up in the sidebar.',
  'hostForm.aliasPlaceholder': 'my-server',
  'hostForm.port': 'Port',
  'hostForm.hostName': 'Host name',
  'hostForm.hostNameHint': 'Address the SSH client connects to.',
  'hostForm.hostNamePlaceholder': '10.0.0.5 or example.com',
  'hostForm.user': 'User',
  'hostForm.userPlaceholder': 'root',
  'hostForm.identityFile': 'Identity file',
  'hostForm.identityHint':
    'Leave empty to use ssh-agent and the default keys (~/.ssh/id_ed25519, id_rsa, …).',
  'hostForm.identityPlaceholder': '~/.ssh/id_ed25519',
  'hostForm.proxyJump': 'Proxy jump',
  'hostForm.proxyJumpHint': 'Connect through another host (ProxyJump).',
  'hostForm.proxyJumpPlaceholder': 'bastion  (optional)',
  'hostForm.note': 'Note',
  'hostForm.notePlaceholder': 'what is this box for?',
  'hostForm.passphrase': 'Key passphrase',
  'hostForm.passphraseHint':
    'Only needed for encrypted keys that are not handled by ssh-agent. Stored with 0600 permissions.',
  'hostForm.passphrasePlaceholder': 'optional, stored in ~/.ssh-explorer/hosts.json',
  'hostForm.aliasRequired': 'Alias is required',
  'hostForm.hostNameRequired': 'Host name is required',
  'hostForm.portRange': 'Port must be between 1 and 65535',
  'hostForm.saveConnect': 'Save & connect',
  'hostForm.saved': 'Saved {alias}',

  // empty states ------------------------------------------------------------
  'empty.directoryTitle': 'Empty directory',
  'empty.directoryText': 'Nothing here yet. Drop files onto the window or use Upload.',

  // viewer / editor ---------------------------------------------------------
  'editor.aria': 'Editing {name}',
  'editor.dirty': '● unsaved',
  'editor.wrap': 'wrap',
  'editor.truncated': 'showing the first {limit} of {size} — read only',
  'editor.meta': '{size} · {mode}',
  'editor.saved': 'Saved {name}',
  'editor.saveFailed': 'Save failed: {error}',
  'editor.discardTitle': 'Discard changes?',
  'editor.discardBody': '{name} has unsaved changes. Close the editor without saving?',
  'editor.discardAction': 'Discard',
  'editor.loadFailed': 'Cannot open {name}: {error}',
  'editor.loadingImage': 'loading image…',
  'editor.binaryTag': 'binary',
  'editor.binaryNotice': 'This file contains binary data, so the text editor stays read-only.',

  // properties --------------------------------------------------------------
  'props.title': 'Properties',
  'props.name': 'Name',
  'props.path': 'Path',
  'props.type': 'Type',
  'props.size': 'Size',
  'props.modified': 'Modified',
  'props.permissions': 'Permissions',
  'props.typeFolder': 'folder',
  'props.typeFile': 'file',
  'props.typeLink': 'symbolic link',
  'props.typeLinkTarget': 'symbolic link → {target}',
  'props.sizeValue': '{size} ({bytes} bytes)',
  'props.copyPath': 'Copy path',
  'props.pathCopied': 'Path copied',
  'clipboard.unavailable': 'Clipboard is not available',

  // file operations ---------------------------------------------------------
  'download.dirUnsupported': 'Directory download is not supported yet — open it and pick files.',
  'download.failed': 'Download failed: {error}',
  'download.savedTo': 'Saved to {path}',
  'download.saveFailed': 'Save failed: {error}',
  'upload.connectFirst': 'Connect to a host first',
  'upload.uploaded': 'Uploaded {name}',
  'upload.existsTitle': 'File exists',
  'upload.existsBody': '{name} already exists in this folder. Replace it?',
  'upload.replace': 'Replace',
  'upload.failed': 'Upload failed: {error}',
  'refresh.failed': 'Refresh failed: {error}',
  'folder.title': 'New folder',
  'folder.label': 'Folder name',
  'folder.placeholder': 'logs',
  'folder.create': 'Create',
  'folder.created': 'Created {name}',
  'file.title': 'New file',
  'file.label': 'File name',
  'file.placeholder': 'notes.txt',
  'file.created': 'Created {name}',
  'rename.title': 'Rename',
  'rename.label': 'New name',
  'rename.action': 'Rename',
  'rename.done': 'Renamed to {name}',
  'delete.title': 'Delete',
  'delete.confirmOne': 'Permanently delete "{name}"? Directories are removed recursively.',
  'delete.confirmMany': 'Permanently delete {count} items? Directories are removed recursively.',
  'delete.partial': '{count} item(s) could not be deleted: {error}',
  'delete.doneOne': 'Deleted "{name}"',
  'delete.doneMany': 'Deleted {count} items',

  // context menu ------------------------------------------------------------
  'menu.open': 'Open',
  'menu.viewImage': 'View image',
  'menu.edit': 'Edit',
  'menu.download': 'Download',
  'menu.rename': 'Rename…',
  'menu.copyPath': 'Copy path',
  'menu.copyName': 'Copy name',
  'menu.pathCopied': 'Path copied',
  'menu.nameCopied': 'Name copied',
  'menu.properties': 'Properties',
  'menu.delete': 'Delete',
  'menu.downloadMany': 'Download {count} files',
  'menu.downloadManyOne': 'Download {count} file',
  'menu.copyPaths': 'Copy {count} paths',
  'menu.copyNames': 'Copy names',
  'menu.deleteMany': 'Delete {count} items',
  'menu.newFolder': 'New folder…',
  'menu.newFile': 'New file…',
  'menu.upload': 'Upload files…',
  'menu.refresh': 'Refresh',
  'menu.selectAll': 'Select all',
  'shortcut.enter': 'Enter',
  'shortcut.f2': 'F2',
  'shortcut.altEnter': 'Alt+Enter',
  'shortcut.del': 'Del',
  'shortcut.ctrlShiftN': 'Ctrl+Shift+N',
  'shortcut.ctrlU': 'Ctrl+U',
  'shortcut.f5': 'F5',
  'shortcut.ctrlA': 'Ctrl+A',

  // status bar --------------------------------------------------------------
  'status.notConnected': 'not connected',
  'status.summary': '{files} files, {dirs} folders',
  'status.summaryOneFile': '{files} file, {dirs} folders',
  'status.summaryOneDir': '{files} files, {dirs} folder',
  'status.summaryOneBoth': '{files} file, {dirs} folder',
  'status.noSelection': 'no selection',
  'status.selectionOne': '{name} · {detail}',
  'status.folder': 'folder',
  'status.selectionMany': '{count} selected · {size}',
  'status.transfersActive': '{count} transfers active',
  'status.transfersActiveOne': '{count} transfer active',
  'status.idle': 'idle',
  'status.backend': 'backend',

  // boot --------------------------------------------------------------------
  'boot.startupFailed': 'Startup failed: {error}',
  'boot.healthFailed': 'Backend health check failed: {error}',
}

const ZH = {
  // static shell ------------------------------------------------------------
  'app.title': 'SSH Explorer',
  'sidebar.addTitle': '新建连接 (Ctrl+N)',
  'sidebar.search': '搜索主机…',
  'sidebar.listAria': 'SSH 主机',
  'sidebar.reload': '重新加载配置',
  'sidebar.reloadTitle': '从磁盘重新读取 ssh 配置',
  'sidebar.language': '语言',
  'sidebar.theme': '主题',
  'sidebar.themeAria': '配色主题',
  'sidebar.mode': '外观',
  'sidebar.modeAria': '浅色、深色或跟随系统',
  'sidebar.modeLight': '浅色',
  'sidebar.modeLightTitle': '始终使用浅色配色',
  'sidebar.modeDark': '深色',
  'sidebar.modeDarkTitle': '始终使用深色配色',
  'sidebar.modeAuto': '自动',
  'sidebar.modeAutoTitle': '跟随系统的浅色/深色设置',
  'sidebar.effects': '效果',
  'sidebar.fxGradient': '渐变',
  'sidebar.fxGradientTitle': '窗口背后的动态渐变色',
  'sidebar.fxGlass': '毛玻璃',
  'sidebar.fxGlassTitle': '毛玻璃面板，模糊其背后的内容',
  'conn.notConnected': '未连接',
  'actions.up': '↑ 上级',
  'actions.upTitle': '上级目录 (Alt+Up)',
  'actions.refreshTitle': '刷新 (F5)',
  'actions.newFolder': '+ 文件夹',
  'actions.newFolderTitle': '新建文件夹 (Ctrl+Shift+N)',
  'actions.upload': '⇪ 上传',
  'actions.uploadTitle': '上传文件',
  'actions.hidden': '隐藏文件',
  'actions.hiddenTitle': '显示以点开头的文件',
  'actions.disconnect': '断开',
  'actions.disconnectTitle': '断开连接',
  'path.aria': '当前路径',
  'table.name': '名称',
  'table.size': '大小',
  'table.time': '修改时间',
  'table.perm': '权限',
  'empty.title': '选择一个主机开始',
  'empty.text': '主机列表来自本地的 ~/.ssh/config，并使用 ssh-agent 和已有密钥静默登录。',
  'empty.add': '添加连接',
  'drop.overlay': '拖放文件以上传',

  // hosts -------------------------------------------------------------------
  'hosts.meta': '{count} 个主机 · {knownHosts}',
  'hosts.metaOne': '{count} 个主机 · {knownHosts}',
  'hosts.noKnownHosts': '无 known_hosts',
  'hosts.noMatchTitle': '没有匹配的主机',
  'hosts.emptyTitle': '未找到主机',
  'hosts.noMatchText': '换个关键词试试。',
  'hosts.emptyText': '在 {path} 中添加 Host 配置，或在此新建连接。',
  'hosts.sectionSaved': '保存在 SSH Explorer 中',
  'hosts.sectionConfig': '来自 ssh 配置',
  'hosts.connecting': '连接中…',
  'hosts.connected': '已连接',
  'hosts.badgeJump': '跳板',
  'hosts.badgeSaved': '已保存',
  'hosts.removeTitle': '删除已保存的连接',
  'hosts.removeConfirmTitle': '删除连接',
  'hosts.removeConfirmBody': '从 SSH Explorer 中删除 “{alias}”？你的 ~/.ssh/config 不会被修改。',
  'hosts.removeAction': '删除',
  'hosts.removed': '已删除 {alias}',
  'hosts.readError': '无法读取主机列表：{error}',
  'hosts.connectError': '无法连接到 {alias}：{error}',
  'hosts.reloaded': 'ssh 配置已重新加载',
  'hosts.reconnected': '已重新连接到 {alias}',
  'hosts.silentFailed': '自动登录 {alias} 失败：{error}',
  'hosts.defaultUser': '用户',

  // connection --------------------------------------------------------------
  'conn.authenticated': '已认证',
  'conn.authLabel': '认证',
  'conn.connectedAt': '连接于 {time}',
  'conn.targetTitle': '{alias} → {target}\n连接于 {time}\n认证: {auth}',
  'session.listError': '无法列出 {path}：{error}',

  // transfers ---------------------------------------------------------------
  'transfer.uploading': '上传中',
  'transfer.download': '下载',
  'transfer.starting': '准备中…',
  'transfer.uploadingEllipsis': '上传中…',
  'transfer.downloadingEllipsis': '下载中…',
  'transfer.failed': '失败',
  'transfer.done': '完成',

  // common ----------------------------------------------------------------
  'common.cancel': '取消',
  'common.close': '关闭',
  'common.save': '保存',
  'common.saving': '保存中…',
  'common.download': '下载',
  'common.copyPath': '复制路径',
  'common.copied': '已复制',
  'common.delete': '删除',
  'common.remove': '删除',
  'common.create': '创建',
  'dialog.ok': '确定',

  // host form ---------------------------------------------------------------
  'hostForm.titleNew': '新建连接',
  'hostForm.titleEdit': '编辑 {alias}',
  'hostForm.subtitle': '保存在 ~/.ssh/config 之外',
  'hostForm.alias': '别名',
  'hostForm.aliasHint': '该主机在侧边栏中显示的名称。',
  'hostForm.aliasPlaceholder': 'my-server',
  'hostForm.port': '端口',
  'hostForm.hostName': '主机名',
  'hostForm.hostNameHint': 'SSH 客户端连接时使用的地址。',
  'hostForm.hostNamePlaceholder': '10.0.0.5 或 example.com',
  'hostForm.user': '用户名',
  'hostForm.userPlaceholder': 'root',
  'hostForm.identityFile': '身份文件',
  'hostForm.identityHint': '留空则使用 ssh-agent 和默认密钥 (~/.ssh/id_ed25519、id_rsa 等)。',
  'hostForm.identityPlaceholder': '~/.ssh/id_ed25519',
  'hostForm.proxyJump': '跳板主机',
  'hostForm.proxyJumpHint': '通过另一台主机连接 (ProxyJump)。',
  'hostForm.proxyJumpPlaceholder': 'bastion  (可选)',
  'hostForm.note': '备注',
  'hostForm.notePlaceholder': '这台机器用来做什么？',
  'hostForm.passphrase': '密钥口令',
  'hostForm.passphraseHint': '仅当加密密钥未由 ssh-agent 处理时才需要。以 0600 权限保存。',
  'hostForm.passphrasePlaceholder': '可选，保存在 ~/.ssh-explorer/hosts.json',
  'hostForm.aliasRequired': '别名为必填项',
  'hostForm.hostNameRequired': '主机名为必填项',
  'hostForm.portRange': '端口必须在 1 到 65535 之间',
  'hostForm.saveConnect': '保存并连接',
  'hostForm.saved': '已保存 {alias}',

  // empty states ------------------------------------------------------------
  'empty.directoryTitle': '空目录',
  'empty.directoryText': '这里还没有内容。将文件拖到窗口，或使用上传。',

  // viewer / editor ---------------------------------------------------------
  'editor.aria': '正在编辑 {name}',
  'editor.dirty': '● 未保存',
  'editor.wrap': '自动换行',
  'editor.truncated': '仅显示前 {limit}（共 {size}）— 只读',
  'editor.meta': '{size} · {mode}',
  'editor.saved': '已保存 {name}',
  'editor.saveFailed': '保存失败：{error}',
  'editor.discardTitle': '放弃更改？',
  'editor.discardBody': '{name} 有未保存的更改。关闭编辑器而不保存？',
  'editor.discardAction': '放弃',
  'editor.loadFailed': '无法打开 {name}：{error}',
  'editor.loadingImage': '正在加载图片…',
  'editor.binaryTag': '二进制',
  'editor.binaryNotice': '此文件包含二进制数据，因此文本编辑器保持只读。',

  // properties --------------------------------------------------------------
  'props.title': '属性',
  'props.name': '名称',
  'props.path': '路径',
  'props.type': '类型',
  'props.size': '大小',
  'props.modified': '修改时间',
  'props.permissions': '权限',
  'props.typeFolder': '文件夹',
  'props.typeFile': '文件',
  'props.typeLink': '符号链接',
  'props.typeLinkTarget': '符号链接 → {target}',
  'props.sizeValue': '{size} ({bytes} 字节)',
  'props.copyPath': '复制路径',
  'props.pathCopied': '路径已复制',
  'clipboard.unavailable': '剪贴板不可用',

  // file operations ---------------------------------------------------------
  'download.dirUnsupported': '暂不支持下载目录 — 请打开目录后选择文件。',
  'download.failed': '下载失败：{error}',
  'download.savedTo': '已保存到 {path}',
  'download.saveFailed': '保存失败：{error}',
  'upload.connectFirst': '请先连接主机',
  'upload.uploaded': '已上传 {name}',
  'upload.existsTitle': '文件已存在',
  'upload.existsBody': '此文件夹中已存在 {name}。要替换它吗？',
  'upload.replace': '替换',
  'upload.failed': '上传失败：{error}',
  'refresh.failed': '刷新失败：{error}',
  'folder.title': '新建文件夹',
  'folder.label': '文件夹名称',
  'folder.placeholder': 'logs',
  'folder.create': '创建',
  'folder.created': '已创建 {name}',
  'file.title': '新建文件',
  'file.label': '文件名称',
  'file.placeholder': 'notes.txt',
  'file.created': '已创建 {name}',
  'rename.title': '重命名',
  'rename.label': '新名称',
  'rename.action': '重命名',
  'rename.done': '已重命名为 {name}',
  'delete.title': '删除',
  'delete.confirmOne': '永久删除 “{name}”？目录将被递归删除。',
  'delete.confirmMany': '永久删除 {count} 个项目？目录将被递归删除。',
  'delete.partial': '{count} 个项目无法删除：{error}',
  'delete.doneOne': '已删除 “{name}”',
  'delete.doneMany': '已删除 {count} 个项目',

  // context menu ------------------------------------------------------------
  'menu.open': '打开',
  'menu.viewImage': '查看图片',
  'menu.edit': '编辑',
  'menu.download': '下载',
  'menu.rename': '重命名…',
  'menu.copyPath': '复制路径',
  'menu.copyName': '复制名称',
  'menu.pathCopied': '路径已复制',
  'menu.nameCopied': '名称已复制',
  'menu.properties': '属性',
  'menu.delete': '删除',
  'menu.downloadMany': '下载 {count} 个文件',
  'menu.downloadManyOne': '下载 {count} 个文件',
  'menu.copyPaths': '复制 {count} 个路径',
  'menu.copyNames': '复制名称',
  'menu.deleteMany': '删除 {count} 个项目',
  'menu.newFolder': '新建文件夹…',
  'menu.newFile': '新建文件…',
  'menu.upload': '上传文件…',
  'menu.refresh': '刷新',
  'menu.selectAll': '全选',
  'shortcut.enter': 'Enter',
  'shortcut.f2': 'F2',
  'shortcut.altEnter': 'Alt+Enter',
  'shortcut.del': 'Del',
  'shortcut.ctrlShiftN': 'Ctrl+Shift+N',
  'shortcut.ctrlU': 'Ctrl+U',
  'shortcut.f5': 'F5',
  'shortcut.ctrlA': 'Ctrl+A',

  // status bar --------------------------------------------------------------
  'status.notConnected': '未连接',
  'status.summary': '{files} 个文件，{dirs} 个文件夹',
  'status.summaryOneFile': '{files} 个文件，{dirs} 个文件夹',
  'status.summaryOneDir': '{files} 个文件，{dirs} 个文件夹',
  'status.summaryOneBoth': '{files} 个文件，{dirs} 个文件夹',
  'status.noSelection': '未选择',
  'status.selectionOne': '{name} · {detail}',
  'status.folder': '文件夹',
  'status.selectionMany': '已选择 {count} 个 · {size}',
  'status.transfersActive': '{count} 个传输进行中',
  'status.transfersActiveOne': '{count} 个传输进行中',
  'status.idle': '空闲',
  'status.backend': '后端',

  // boot --------------------------------------------------------------------
  'boot.startupFailed': '启动失败：{error}',
  'boot.healthFailed': '后端健康检查失败：{error}',
}

const DICT = { en: EN, zh: ZH }
const FALLBACK = 'en'
const STORAGE_KEY = 'sshx.lang'

function detectLang() {
  let saved = null
  try {
    saved = localStorage.getItem(STORAGE_KEY)
  } catch {
    /* localStorage can be unavailable in some sandboxes */
  }
  if (saved && DICT[saved]) return saved
  const preferred =
    (typeof navigator !== 'undefined' && navigator.languages && navigator.languages[0]) ||
    (typeof navigator !== 'undefined' && navigator.language) ||
    FALLBACK
  return String(preferred).toLowerCase().startsWith('zh') ? 'zh' : FALLBACK
}

let lang = detectLang()

export function getLang() {
  return lang
}

export function t(key, params) {
  const table = DICT[lang] || DICT[FALLBACK]
  let value = table[key]
  if (value === undefined) value = DICT[FALLBACK][key]
  if (value === undefined) return key
  if (params) {
    value = value.replace(/\{(\w+)\}/g, (match, name) =>
      params[name] === undefined || params[name] === null ? match : String(params[name])
    )
  }
  return value
}

export function setLang(next) {
  if (!DICT[next] || next === lang) {
    if (DICT[next]) persistLang(next)
    return
  }
  lang = next
  persistLang(next)
  syncDocumentLang()
}

function persistLang(next) {
  try {
    localStorage.setItem(STORAGE_KEY, next)
  } catch {
    /* ignore storage failures */
  }
}

function syncDocumentLang() {
  if (typeof document !== 'undefined' && document.documentElement) {
    document.documentElement.lang = lang === 'zh' ? 'zh-CN' : 'en'
  }
}

// Translates everything tagged in the HTML shell:
//   data-i18n="key"              -> textContent
//   data-i18n-placeholder="key"  -> placeholder attribute
//   data-i18n-title="key"        -> title attribute
//   data-i18n-aria-label="key"   -> aria-label attribute
export function applyStaticTranslations(root = document) {
  for (const node of root.querySelectorAll('[data-i18n]')) node.textContent = t(node.dataset.i18n)
  for (const node of root.querySelectorAll('[data-i18n-placeholder]'))
    node.setAttribute('placeholder', t(node.dataset.i18nPlaceholder))
  for (const node of root.querySelectorAll('[data-i18n-title]'))
    node.setAttribute('title', t(node.dataset.i18nTitle))
  for (const node of root.querySelectorAll('[data-i18n-aria-label]'))
    node.setAttribute('aria-label', t(node.dataset.i18nAriaLabel))
}

export function initI18n() {
  syncDocumentLang()
  applyStaticTranslations()
  return lang
}
