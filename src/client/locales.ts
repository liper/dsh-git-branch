/**
 * Locale dictionaries for the composer branch picker and worktree actions.
 * zh is the key source; en is `Record<GitWorktreeKey, string>`, so a
 * missing translation fails the build instead of surfacing a raw key.
 */

/** Every copy key the plugin surfaces (chip, picker, dialogs). */
export type GitWorktreeKey =
  | 'menuBranches'
  | 'menuLocalBranches'
  | 'menuWorktrees'
  | 'menuRemoteBranches'
  | 'menuSearchPlaceholder'
  | 'menuNoMatches'
  | 'menuNoBranches'
  | 'menuLocate'
  | 'menuExpandAll'
  | 'menuCollapseAll'
  | 'menuNewBranchPlaceholder'
  | 'menuNewBranchBad'
  | 'menuNewBranchExists'
  | 'menuFetch'
  | 'menuUpdate'
  | 'menuPush'
  | 'menuPushUnavailable'
  | 'ctxCheckout'
  | 'ctxHop'
  | 'ctxWorktree'
  | 'ctxWorktreeCut'
  | 'ctxCreate'
  | 'ctxCreateCheckout'
  | 'ctxRename'
  | 'ctxDelete'
  | 'ctxCopyName'
  | 'ctxCopyPath'
  | 'renameBranchTitle'
  | 'renameBranchBusy'
  | 'createFlyAsk'
  | 'createFlyAskFrom'
  | 'cutoutFlyAsk'
  | 'createCheckoutConfirm'
  | 'deleteBranchAsk'
  | 'deleteBranchBusy'
  | 'fetchDone'
  | 'updateDone'
  | 'updateUpToDate'
  | 'pushDone'
  | 'pushUpToDate'
  | 'aheadTitle'
  | 'behindTitle'
  | 'worktreeAskNew'
  | 'worktreeAskRemote'
  | 'worktreeAskReuse'
  | 'worktreeBusy'
  | 'createBranchBusy'
  | 'actionCancel'
  | 'actionConfirm'
  | 'errorGeneric'
  | 'manager.running'
  | 'excludeWarning'
  | 'pruneDone'
  | 'pruneFailed'
  | 'worktreeRemove.menu'
  | 'worktreeRemove.desc'
  | 'worktreeRemove.descBranch'
  | 'worktreeRemove.inspecting'
  | 'worktreeRemove.dirty.one'
  | 'worktreeRemove.dirty.other'
  | 'worktreeRemove.clean'
  | 'worktreeRemove.ahead'
  | 'worktreeRemove.sessions.one'
  | 'worktreeRemove.sessions.other'
  | 'worktreeRemove.busy'
  | 'hover.copied'
  | 'copy'

/** English dictionary — complete by construction. */
export const en: Record<GitWorktreeKey, string> = {
  menuBranches: 'Branches',
  menuLocalBranches: 'Local branches',
  menuWorktrees: 'Worktrees',
  menuRemoteBranches: 'Remote branches',
  menuSearchPlaceholder: 'Search branches',
  menuNoMatches: 'No matching branches',
  menuNoBranches: 'No branches yet',
  menuLocate: 'Locate current branch',
  menuExpandAll: 'Expand all',
  menuCollapseAll: 'Collapse all',
  menuNewBranchPlaceholder: 'New branch name',
  menuNewBranchBad: 'Git will not accept this name',
  menuNewBranchExists: 'A branch with this name already exists',
  menuFetch: 'Fetch',
  menuUpdate: 'Update current branch from upstream',
  menuPush: 'Push current branch to upstream',
  menuPushUnavailable: 'No upstream or commits to push',
  ctxCheckout: 'Check out',
  ctxHop: 'Go to this worktree',
  ctxWorktree: 'Create worktree',
  ctxWorktreeCut: 'New branch and worktree',
  ctxCreate: 'New branch',
  ctxCreateCheckout: 'New branch and check out',
  ctxRename: 'Rename branch',
  ctxDelete: 'Delete branch',
  ctxCopyName: 'Copy branch',
  ctxCopyPath: 'Copy path',
  renameBranchTitle: 'Rename {branch}',
  renameBranchBusy: 'Renaming…',
  createFlyAsk: 'Enter a new branch name',
  createFlyAskFrom: 'New branch from {branch}',
  cutoutFlyAsk: 'Cut a new branch from {branch} into a worktree',
  createCheckoutConfirm: 'Create and check out',
  deleteBranchAsk: 'Delete branch {branch}? Unmerged branches are refused.',
  deleteBranchBusy: 'Deleting…',
  fetchDone: 'Remote branches synced',
  updateDone: '{branch} fast-forwarded to its upstream',
  updateUpToDate: 'Already up to date',
  pushDone: '{branch} pushed to its upstream',
  pushUpToDate: 'Remote already up to date',
  aheadTitle: '{n} commits ahead of upstream',
  behindTitle: '{n} commits behind upstream',
  worktreeAskNew: 'Create a worktree from {branch}?',
  worktreeAskRemote: 'Create a worktree from this remote branch?',
  worktreeAskReuse: 'Switch to the {branch} worktree?',
  worktreeBusy: 'Creating…',
  createBranchBusy: 'Creating…',
  actionCancel: 'Cancel',
  actionConfirm: 'Confirm',
  errorGeneric: 'Git worktree: {message}',
  'manager.running': 'A session is running here; removal is unavailable',
  excludeWarning: 'The ignore rule for the repository could not be written; `.dsh/` will show as untracked: {message}',
  pruneDone: 'Auto-removed {n} stale worktree(s)',
  pruneFailed: '{n} worktree(s) could not be auto-removed',
  'worktreeRemove.menu': 'Remove worktree',
  'worktreeRemove.desc': 'This removes the worktree from git and deletes the folder “{path}”.',
  'worktreeRemove.descBranch': 'The branch {branch} is kept.',
  'worktreeRemove.inspecting': 'Inspecting worktree…',
  'worktreeRemove.dirty.one': '{n} uncommitted file will be deleted with the folder.',
  'worktreeRemove.dirty.other': '{n} uncommitted files will be deleted with the folder.',
  'worktreeRemove.clean': 'No uncommitted changes.',
  'worktreeRemove.ahead': '{n} commits ahead of upstream, kept on the branch.',
  'worktreeRemove.sessions.one': '{n} session in this workspace will be archived too.',
  'worktreeRemove.sessions.other': '{n} sessions in this workspace will be archived too.',
  'worktreeRemove.busy': 'Removing…',
  'hover.copied': 'Copied',
  copy: 'Copy',
}

/** 中文词典。 */
export const zh: Record<GitWorktreeKey, string> = {
  menuBranches: '分支',
  menuLocalBranches: '本地分支',
  menuWorktrees: '工作树',
  menuRemoteBranches: '远程分支',
  menuSearchPlaceholder: '搜索分支',
  menuNoMatches: '没有匹配的分支',
  menuNoBranches: '暂无分支',
  menuLocate: '定位当前分支',
  menuExpandAll: '全部展开',
  menuCollapseAll: '全部折叠',
  menuNewBranchPlaceholder: '新分支名称',
  menuNewBranchBad: 'Git 不接受该名称',
  menuNewBranchExists: '同名分支已存在',
  menuFetch: '提取',
  menuUpdate: '更新当前分支',
  menuPush: '推送当前分支',
  menuPushUnavailable: '没有上游或没有可推送的提交',
  ctxCheckout: '签出',
  ctxHop: '跳到此工作树',
  ctxWorktree: '创建工作树',
  ctxWorktreeCut: '新建分支并创建工作树',
  ctxCreate: '新建',
  ctxCreateCheckout: '新建并检出',
  ctxRename: '重命名分支',
  ctxDelete: '删除分支',
  ctxCopyName: '复制分支',
  ctxCopyPath: '复制路径',
  renameBranchTitle: '重命名 {branch}',
  renameBranchBusy: '重命名中…',
  createFlyAsk: '输入新分支名称',
  createFlyAskFrom: '从 {branch} 新建分支',
  cutoutFlyAsk: '从 {branch} 切出新分支并创建工作树',
  createCheckoutConfirm: '新建并检出',
  deleteBranchAsk: '是否删除分支 {branch}？未合并的分支会被拒绝。',
  deleteBranchBusy: '删除中…',
  fetchDone: '远程分支已同步',
  updateDone: '{branch} 已快进到远程最新',
  updateUpToDate: '已是最新',
  pushDone: '{branch} 已推送到远程',
  pushUpToDate: '远程已是最新',
  aheadTitle: '领先上游 {n} 个提交',
  behindTitle: '落后上游 {n} 个提交',
  worktreeAskNew: '是否从 {branch} 新建工作树？',
  worktreeAskRemote: '从该远程分支新建工作树？',
  worktreeAskReuse: '是否切到 {branch} 工作树？',
  worktreeBusy: '创建中…',
  createBranchBusy: '创建中…',
  actionCancel: '取消',
  actionConfirm: '确认',
  errorGeneric: 'Git 工作树：{message}',
  'manager.running': '有进行中的会话，暂不能删除',
  excludeWarning: '仓库忽略规则写入失败，`.dsh/` 将显示为未跟踪目录：{message}',
  pruneDone: '已自动清理 {n} 个旧工作树',
  pruneFailed: '{n} 个工作树自动清理失败',
  'worktreeRemove.menu': '删除工作树',
  'worktreeRemove.desc': '将从 git 移除该工作树并删除目录“{path}”。',
  'worktreeRemove.descBranch': '分支 {branch} 将保留。',
  'worktreeRemove.inspecting': '正在检查工作树…',
  'worktreeRemove.dirty.one': '{n} 个未提交文件将随目录一并删除。',
  'worktreeRemove.dirty.other': '{n} 个未提交文件将随目录一并删除。',
  'worktreeRemove.clean': '无未提交改动。',
  'worktreeRemove.ahead': '分支领先上游 {n} 个提交，提交将保留在分支上。',
  'worktreeRemove.sessions.one': '该工作区下的 {n} 个会话将一并归档。',
  'worktreeRemove.sessions.other': '该工作区下的 {n} 个会话将一并归档。',
  'worktreeRemove.busy': '删除中…',
  'hover.copied': '已复制',
  copy: '复制',
}
