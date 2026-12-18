"use client"

import { Command } from "cmdk"
import * as Dialog from "@radix-ui/react-dialog"
import { useState, memo } from "react"
import { MessageSquare, Sun, Moon, Plus, Folder, Cpu, Search } from "lucide-react"
import { cn } from "@/lib/utils"
import { useReturnFocus } from "@/hooks/useReturnFocus"
import type { Model } from "@/types"
import type { Project, Chat } from "@/components/chat/sidebar/types"

interface CommandPaletteProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  onNewChat: () => void
  onToggleTheme: () => void
  models: Model[]
  selectedModel: string
  onModelChange: (model: string) => void
  projects: Project[]
  standaloneChats: Chat[]
  chats: Chat[]
  onSelectProject: (id: number) => void
  onSelectChat: (id: number) => void
  onSelectStandaloneChat: (id: number) => void
}

export const CommandPalette = memo(function CommandPalette({
  open,
  onOpenChange,
  onNewChat,
  onToggleTheme,
  models,
  selectedModel,
  onModelChange,
  projects,
  standaloneChats,
  chats,
  onSelectProject,
  onSelectChat,
  onSelectStandaloneChat,
}: CommandPaletteProps) {
  const [search, setSearch] = useState("")
  // Opened only by Ctrl+K (Cmd+K on a Mac), never a Dialog.Trigger: hand focus back by hand.
  const returnFocus = useReturnFocus()

  // Handler to close and reset search
  const handleClose = () => {
    setSearch("")
    onOpenChange(false)
  }

  // A Radix dialog, like the app's other dialogs: Escape and a backdrop click
  // close it, focus stays inside while it is open and returns to whatever had
  // it before, and the page behind is inert to assistive technology.
  return (
    <Dialog.Root open={open} onOpenChange={(next) => { if (!next) handleClose() }}>
      <Dialog.Portal>
        {/* Backdrop */}
        <Dialog.Overlay className="fixed inset-0 z-50 bg-black/50 backdrop-blur-sm animate-in fade-in duration-200" />

        {/* Command Dialog */}
        <Dialog.Content
          {...returnFocus}
          className="fixed left-1/2 top-[20%] z-50 -translate-x-1/2 w-full max-w-lg animate-in fade-in slide-in-from-bottom-4 duration-200 focus:outline-none"
        >
        <Dialog.Title className="sr-only">Command palette</Dialog.Title>
        <Dialog.Description className="sr-only">
          Search chats, projects and models, or run a command.
        </Dialog.Description>
        <Command
          className="bg-popover border border-border rounded-xl shadow-2xl overflow-hidden"
          shouldFilter={true}
        >
          <div className="flex items-center gap-2 px-4 py-3 border-b border-border">
            <Search className="h-4 w-4 text-muted-foreground" />
            <Command.Input
              value={search}
              onValueChange={setSearch}
              placeholder="Type a command or search..."
              className="flex-1 bg-transparent text-sm outline-none placeholder:text-muted-foreground"
              // No autoFocus: Radix focuses this first field itself, after it
              // has recorded the opener that focus returns to on close.
            />
            <kbd className="hidden sm:inline-flex items-center gap-1 px-2 py-0.5 text-xs text-muted-foreground bg-muted rounded border border-border">
              esc
            </kbd>
          </div>

          <Command.List className="max-h-[300px] overflow-y-auto p-2">
            <Command.Empty className="py-6 text-center text-sm text-muted-foreground">
              No results found.
            </Command.Empty>

            {/* Quick Actions */}
            <Command.Group heading="Quick Actions" className="[&_[cmdk-group-heading]]:px-2 [&_[cmdk-group-heading]]:py-1.5 [&_[cmdk-group-heading]]:text-xs [&_[cmdk-group-heading]]:font-semibold [&_[cmdk-group-heading]]:text-muted-foreground">
              <CommandItem
                onSelect={() => {
                  onNewChat()
                  handleClose()
                }}
              >
                <Plus className="h-4 w-4" />
                <span>New Chat</span>
                <kbd className="ml-auto text-xs text-muted-foreground">Create</kbd>
              </CommandItem>

              <CommandItem
                onSelect={() => {
                  onToggleTheme()
                  handleClose()
                }}
              >
                <Sun className="h-4 w-4 dark:hidden" />
                <Moon className="h-4 w-4 hidden dark:block" />
                <span>Toggle Theme</span>
                <kbd className="ml-auto text-xs text-muted-foreground">Appearance</kbd>
              </CommandItem>
            </Command.Group>

            {/* Models */}
            {models.length > 0 && (
              <Command.Group heading="Switch Model" className="[&_[cmdk-group-heading]]:px-2 [&_[cmdk-group-heading]]:py-1.5 [&_[cmdk-group-heading]]:text-xs [&_[cmdk-group-heading]]:font-semibold [&_[cmdk-group-heading]]:text-muted-foreground">
                {models.map((model) => (
                  <CommandItem
                    key={model.model}
                    onSelect={() => {
                      onModelChange(model.model)
                      handleClose()
                    }}
                  >
                    <Cpu className="h-4 w-4" />
                    <span>{model.name}</span>
                    {selectedModel === model.model && (
                      <span className="ml-auto text-xs text-primary">Active</span>
                    )}
                  </CommandItem>
                ))}
              </Command.Group>
            )}

            {/* Standalone Chats */}
            {standaloneChats.length > 0 && (
              <Command.Group heading="Quick Chats" className="[&_[cmdk-group-heading]]:px-2 [&_[cmdk-group-heading]]:py-1.5 [&_[cmdk-group-heading]]:text-xs [&_[cmdk-group-heading]]:font-semibold [&_[cmdk-group-heading]]:text-muted-foreground">
                {standaloneChats.map((chat) => (
                  <CommandItem
                    key={chat.id}
                    onSelect={() => {
                      onSelectStandaloneChat(chat.id)
                      handleClose()
                    }}
                  >
                    <MessageSquare className="h-4 w-4" />
                    <span>{chat.title}</span>
                  </CommandItem>
                ))}
              </Command.Group>
            )}

            {/* Projects */}
            {projects.length > 0 && (
              <Command.Group heading="Projects" className="[&_[cmdk-group-heading]]:px-2 [&_[cmdk-group-heading]]:py-1.5 [&_[cmdk-group-heading]]:text-xs [&_[cmdk-group-heading]]:font-semibold [&_[cmdk-group-heading]]:text-muted-foreground">
                {projects.map((project) => (
                  <CommandItem
                    key={project.id}
                    onSelect={() => {
                      onSelectProject(project.id)
                      handleClose()
                    }}
                  >
                    <Folder className="h-4 w-4" />
                    <span>{project.name}</span>
                  </CommandItem>
                ))}
              </Command.Group>
            )}

            {/* Project Chats */}
            {chats.length > 0 && (
              <Command.Group heading="Project Chats" className="[&_[cmdk-group-heading]]:px-2 [&_[cmdk-group-heading]]:py-1.5 [&_[cmdk-group-heading]]:text-xs [&_[cmdk-group-heading]]:font-semibold [&_[cmdk-group-heading]]:text-muted-foreground">
                {chats.map((chat) => (
                  <CommandItem
                    key={chat.id}
                    onSelect={() => {
                      onSelectChat(chat.id)
                      handleClose()
                    }}
                  >
                    <MessageSquare className="h-4 w-4" />
                    <span>{chat.title}</span>
                  </CommandItem>
                ))}
              </Command.Group>
            )}
          </Command.List>

          <div className="px-4 py-2 border-t border-border flex items-center gap-4 text-xs text-muted-foreground">
            <div className="flex items-center gap-1">
              <kbd className="px-1.5 py-0.5 bg-muted rounded border border-border">up/down</kbd>
              <span>Navigate</span>
            </div>
            <div className="flex items-center gap-1">
              <kbd className="px-1.5 py-0.5 bg-muted rounded border border-border">enter</kbd>
              <span>Select</span>
            </div>
            <div className="flex items-center gap-1">
              <kbd className="px-1.5 py-0.5 bg-muted rounded border border-border">esc</kbd>
              <span>Close</span>
            </div>
          </div>
        </Command>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
})

function CommandItem({
  children,
  onSelect,
}: {
  children: React.ReactNode
  onSelect: () => void
}) {
  return (
    <Command.Item
      onSelect={onSelect}
      className={cn(
        "flex items-center gap-3 px-3 py-2 rounded-lg cursor-pointer text-sm",
        "text-foreground/80 hover:text-foreground",
        "data-[selected=true]:bg-accent data-[selected=true]:text-foreground",
        "transition-colors"
      )}
    >
      {children}
    </Command.Item>
  )
}
