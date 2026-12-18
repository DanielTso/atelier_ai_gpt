'use client'

import { memo, type ReactNode } from "react"
import { motion } from "framer-motion"
import { ArrowLeft, MessageSquare, Pin, MoreVertical, Pencil, Trash2, SlidersHorizontal } from "lucide-react"
import * as DropdownMenu from "@radix-ui/react-dropdown-menu"
import { cn } from "@/lib/utils"
import { useLocalStorage } from "@/hooks/useLocalStorage"
import { ProjectContextRail } from "@/components/chat/ProjectContextRail"
import { Shimmer } from "@/components/chat/LoadingSkeletons"
import { ChatContextMenu } from "@/components/chat/ChatContextMenu"
import type { ChatPreview, ChatRowActions } from "@/types"
import type { ProjectDocuments } from "@/hooks/useProjectDocuments"
import type { Project } from "@/components/chat/sidebar/types"

interface ProjectLandingPageProps {
  project: { id: number; name: string; memory?: string | null; instructions?: string | null }
  /** Full project list — feeds the row menu's "Move to..." submenu. */
  projects: Project[]
  chatPreviews: ChatPreview[]
  loading: boolean
  composer: ReactNode
  onSelectChat: (chatId: number) => void
  /** The project's document list for the Files rail, shared with the documents dialog (U13). */
  docs: ProjectDocuments
  onAddFiles: () => void
  onSaveContext: (id: number, fields: { memory?: string; instructions?: string }) => void | Promise<unknown>
  /** The rail accepted a memory suggestion — keep the parent's project state in step (U6). */
  onMemoryChanged?: (projectId: number, memory: string) => void
  onDeleteProject: (id: number) => void
  onBack: () => void
  onRename: () => void
  /** Opens the per-project defaults dialog (default persona and model). */
  onOpenProjectSettings?: (id: number) => void
  /** Rename/move/archive/delete for the chat rows — same handlers the sidebar uses. */
  chatActions: ChatRowActions
  /** Source-scoping for grounded retrieval — EXCLUDED document ids + setter. */
  excludedDocIds?: number[]
  onExcludedChange?: (ids: number[]) => void
}

function formatShortDate(date: Date | null): string {
  if (!date) return ""
  const d = new Date(date)
  return d.toLocaleDateString("en-US", { month: "short", day: "numeric" })
}

export const ProjectLandingPage = memo(function ProjectLandingPage({
  project,
  projects,
  chatPreviews,
  loading,
  composer,
  onSelectChat,
  docs,
  onAddFiles,
  onSaveContext,
  onMemoryChanged,
  onDeleteProject,
  onBack,
  onRename,
  onOpenProjectSettings,
  chatActions,
  excludedDocIds,
  onExcludedChange,
}: ProjectLandingPageProps) {
  const [pinnedIds, setPinnedIds] = useLocalStorage<number[]>(
    'pinned-project-ids',
    [],
    v => Array.isArray(v) && v.every(x => typeof x === 'number'),
  )
  const isPinned = pinnedIds.includes(project.id)
  const togglePin = () =>
    setPinnedIds(prev => (prev.includes(project.id) ? prev.filter(id => id !== project.id) : [...prev, project.id]))

  return (
    <div className="flex-1 flex flex-col overflow-hidden">
      {/* Header */}
      <div className="flex items-center gap-3 px-6 py-4 border-b border-border/40">
        <div className="flex flex-col gap-1.5 min-w-0">
          <button
            onClick={onBack}
            className="flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground transition-colors w-fit"
          >
            <ArrowLeft className="h-4 w-4" />
            All projects
          </button>
          <h1 className="text-xl font-serif font-medium text-foreground truncate">{project.name}</h1>
        </div>
        <div className="ml-auto flex items-center gap-1">
          <button
            onClick={togglePin}
            aria-label={isPinned ? `Unpin project ${project.name}` : `Pin project ${project.name}`}
            title={isPinned ? "Unpin project" : "Pin project"}
            className={cn(
              "p-2 rounded-lg transition-colors",
              isPinned ? "text-primary hover:bg-accent" : "text-muted-foreground hover:bg-accent hover:text-foreground",
            )}
          >
            <Pin className={cn("h-4 w-4", isPinned && "fill-current")} />
          </button>
          <DropdownMenu.Root>
            <DropdownMenu.Trigger asChild>
              <button
                aria-label={`Project options for ${project.name}`}
                className="p-2 rounded-lg text-muted-foreground hover:bg-accent hover:text-foreground transition-colors"
              >
                <MoreVertical className="h-4 w-4" />
              </button>
            </DropdownMenu.Trigger>
            <DropdownMenu.Portal>
              <DropdownMenu.Content
                align="end"
                sideOffset={6}
                className="min-w-[160px] glass-panel rounded-xl p-1.5 shadow-2xl border border-border z-50 data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=open]:zoom-in-95 data-[state=open]:slide-in-from-top-1 duration-150"
              >
                <DropdownMenu.Item
                  onClick={onRename}
                  className="flex items-center gap-2.5 px-3 py-2 text-sm rounded-lg cursor-pointer hover:bg-accent focus:bg-accent outline-none transition-colors"
                >
                  <Pencil className="h-3.5 w-3.5 text-muted-foreground" />
                  Rename
                </DropdownMenu.Item>
                {onOpenProjectSettings && (
                  <DropdownMenu.Item
                    onClick={() => onOpenProjectSettings(project.id)}
                    className="flex items-center gap-2.5 px-3 py-2 text-sm rounded-lg cursor-pointer hover:bg-accent focus:bg-accent outline-none transition-colors"
                  >
                    <SlidersHorizontal className="h-3.5 w-3.5 text-muted-foreground" />
                    Project settings
                  </DropdownMenu.Item>
                )}
                <DropdownMenu.Item
                  onClick={() => onDeleteProject(project.id)}
                  className="flex items-center gap-2.5 px-3 py-2 text-sm rounded-lg cursor-pointer text-destructive hover:bg-destructive/10 focus:bg-destructive/10 outline-none transition-colors"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  Delete
                </DropdownMenu.Item>
              </DropdownMenu.Content>
            </DropdownMenu.Portal>
          </DropdownMenu.Root>
        </div>
      </div>

      {/* Chats column + context rail */}
      <div className="flex-1 flex overflow-hidden">
        {/* LEFT: Chats */}
        <div className="flex-1 flex flex-col overflow-hidden">
          {/* Composer — start a new chat in this project (centered, max-width) */}
          <div className="w-full max-w-3xl mx-auto px-4 mt-6 focus-within:ring-1 focus-within:ring-primary/30 rounded-2xl transition-shadow">{composer}</div>

          {/* Chat List — centered column matching the composer width */}
          <div className="flex-1 overflow-y-auto mt-3 w-full max-w-3xl mx-auto px-4 pb-4">
            {loading ? (
              <div className="space-y-3 mt-3">
                {[1, 2, 3].map((i) => (
                  <div key={i} className="rounded-xl border border-border/30 p-4">
                    <div className="flex items-center justify-between">
                      <Shimmer className="h-4 w-40" />
                      <Shimmer className="h-3 w-14" />
                    </div>
                    <Shimmer className="h-3 w-64 mt-2.5" />
                  </div>
                ))}
              </div>
            ) : chatPreviews.length === 0 ? (
              <motion.div
                className="flex flex-col items-center justify-center py-16 text-muted-foreground"
                initial={{ opacity: 0, y: 8 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ duration: 0.4, ease: 'easeOut' }}
              >
                <div className="w-14 h-14 rounded-2xl bg-linear-to-br from-primary/15 to-primary/5 ring-1 ring-primary/15 flex items-center justify-center mb-3">
                  <MessageSquare className="h-6 w-6 text-primary/70" />
                </div>
                <p className="text-sm">No chats yet</p>
                <p className="text-xs mt-1 text-muted-foreground/70">Start a conversation in this project</p>
              </motion.div>
            ) : (
              <div className="mt-1">
                {chatPreviews.map((chat, idx) => (
                  // A plain div, not a button: the row hosts the menu-trigger
                  // button (ChatContextMenu) and interactive elements must not
                  // nest. Mirrors the sidebar's ChatItem: the click lives on the
                  // row, the keyboard reaches it through the title button, whose
                  // click bubbles here; the `group` class drives the trigger's
                  // hover/focus reveal.
                  <motion.div
                    key={chat.id}
                    onClick={() => onSelectChat(chat.id)}
                    initial={{ opacity: 0, y: 6 }}
                    animate={{ opacity: 1, y: 0 }}
                    transition={{ duration: 0.25, delay: Math.min(idx * 0.03, 0.3) }}
                    className={cn(
                      "group w-full text-left px-4 py-3.5 flex items-start gap-3 hover:bg-muted/40 transition-colors cursor-pointer",
                      idx !== chatPreviews.length - 1 && "border-b border-border/30"
                    )}
                  >
                    <MessageSquare className="h-4 w-4 mt-0.5 shrink-0 text-muted-foreground/60" />
                    <div className="flex-1 min-w-0">
                      <div className="flex items-baseline justify-between gap-3">
                        <button
                          type="button"
                          className="flex min-w-0 cursor-pointer rounded text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                        >
                          <span className="font-medium text-sm text-foreground truncate">
                            {chat.title}
                          </span>
                        </button>
                        <span className="text-xs text-muted-foreground shrink-0">
                          {formatShortDate(chat.createdAt)}
                        </span>
                      </div>
                      {chat.preview && (
                        <p className="text-xs text-muted-foreground/70 mt-1 truncate">
                          {chat.preview}
                        </p>
                      )}
                    </div>
                    {/* isArchived omitted: previews exclude archived chats by construction */}
                    <ChatContextMenu
                      chatId={chat.id}
                      currentProjectId={project.id}
                      projects={projects}
                      onMove={chatActions.moveChat}
                      onRename={chatActions.renameChat}
                      onArchive={chatActions.archiveChat}
                      onDelete={chatActions.deleteChat}
                    />
                  </motion.div>
                ))}
              </div>
            )}
          </div>
        </div>

        {/* RIGHT: Context rail — keyed by project so local edit state resets per project */}
        <ProjectContextRail key={project.id} project={project} onSaveContext={onSaveContext} onMemoryChanged={onMemoryChanged} docs={docs} onAddFiles={onAddFiles} excludedDocIds={excludedDocIds} onExcludedChange={onExcludedChange} />
      </div>
    </div>
  )
})
