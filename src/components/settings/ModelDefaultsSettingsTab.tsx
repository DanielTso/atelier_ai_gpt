'use client'

import { memo, useState, useEffect } from 'react'
import { Loader2, Plus, Trash2 } from 'lucide-react'
import { toast } from 'sonner'
import { getSetting, setSettings } from '@/app/actions'
import { usePersonas } from '@/hooks/usePersonas'
import { cn } from '@/lib/utils'
import type { Model } from '@/types'

interface ModelDefaultsSettingsTabProps {
  models: Model[]
  onSettingsChanged?: () => void
}

export const ModelDefaultsSettingsTab = memo(function ModelDefaultsSettingsTab({
  models,
  onSettingsChanged,
}: ModelDefaultsSettingsTabProps) {
  // The saved default model as read (null: none saved, or it could not be read),
  // and the user's own pick in this form (null: not touched). What the select
  // shows and what a save writes are derived from both and the model list, which
  // can still be loading, have failed, or lack a provider (no Anthropic key yet).
  const [savedModel, setSavedModel] = useState<string | null>(null)
  const [pickedModel, setPickedModel] = useState<string | null>(null)
  const [defaultSystemPrompt, setDefaultSystemPrompt] = useState('')
  const [saving, setSaving] = useState(false)
  const [loaded, setLoaded] = useState(false)

  const {
    personas,
    addPersona,
    deletePersona,
  } = usePersonas()

  // New persona form
  const [showNewPersona, setShowNewPersona] = useState(false)
  const [newName, setNewName] = useState('')
  const [newIcon, setNewIcon] = useState('')
  const [newPrompt, setNewPrompt] = useState('')
  const [newGrounded, setNewGrounded] = useState(false)

  useEffect(() => {
    async function load() {
      try {
        const [model, prompt] = await Promise.all([
          getSetting('default-model'),
          getSetting('default-system-prompt'),
        ])
        if (model) setSavedModel(model)
        if (prompt) setDefaultSystemPrompt(prompt)
      } catch {
        // Show the form with empty defaults rather than an endless spinner.
        toast.error("Couldn't load the saved defaults")
      } finally {
        setLoaded(true)
      }
    }
    load()
  }, [])

  const isClaude = (id: string) => id.startsWith('claude')
  const savedListed = savedModel != null && models.some(m => m.model === savedModel)
  // Stale: the list HAS models of the saved one's provider, just not that one
  // (retired or renamed). An empty list (loading, failed) or a list with none of
  // its provider (no key yet) says nothing about it.
  const savedStale = savedModel != null && !savedListed && models.some(m => isClaude(m.model) === isClaude(savedModel))
  // Not judgeable right now: shown as itself, never as "Use first available".
  const savedUnknown = savedModel != null && !savedListed && !savedStale
  const selectedModel = pickedModel ?? (savedListed || savedUnknown ? savedModel! : '')

  const handleSave = async () => {
    setSaving(true)
    try {
      // The default model is written when the user picked one (an empty pick,
      // "Use first available", clears it), or cleared when the saved one is
      // stale (§2.5: skipping the write left a retired model in place).
      // Otherwise it is left as saved.
      const entries: { key: string; value: string }[] = []
      if (pickedModel != null) entries.push({ key: 'default-model', value: pickedModel })
      else if (savedStale) entries.push({ key: 'default-model', value: '' })
      entries.push({ key: 'default-system-prompt', value: defaultSystemPrompt })
      await setSettings(entries)
      toast.success('Defaults saved')
      onSettingsChanged?.()
    } catch {
      toast.error("Couldn't save the defaults")
    } finally {
      setSaving(false)
    }
  }

  const handleAddPersona = () => {
    if (!newName.trim() || !newPrompt.trim()) return
    addPersona({
      name: newName.trim(),
      icon: newIcon || '🤖',
      prompt: newPrompt.trim(),
      grounded: newGrounded,
    })
    setNewName('')
    setNewIcon('')
    setNewPrompt('')
    setNewGrounded(false)
    setShowNewPersona(false)
  }

  if (!loaded) {
    return (
      <div className="flex items-center justify-center py-12">
        <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
      </div>
    )
  }

  const claudeModels = models.filter(m => m.model.startsWith('claude'))
  const imageModels = models.filter(m => m.model.includes('image'))

  return (
    <div className="space-y-6">
      {/* Default Model */}
      <div className="space-y-2">
        <label className="text-sm font-medium">Default Model</label>
        <p className="text-xs text-muted-foreground">
          Automatically selected when you start a new chat.
        </p>
        <select
          value={selectedModel}
          onChange={(e) => setPickedModel(e.target.value)}
          className="w-full px-3 py-2 bg-background border border-border rounded-lg text-sm focus:outline-none focus:ring-1 focus:ring-primary/50 transition-all appearance-none"
        >
          <option value="">Use first available</option>
          {savedUnknown && (
            <option value={savedModel!}>{savedModel} (saved — not in the model list right now)</option>
          )}
          {claudeModels.length > 0 && (
            <optgroup label="Claude">
              {claudeModels.map(m => (
                <option key={m.model} value={m.model}>{m.name}</option>
              ))}
            </optgroup>
          )}
          {imageModels.length > 0 && (
            <optgroup label="Image">
              {imageModels.map(m => (
                <option key={m.model} value={m.model}>{m.name}</option>
              ))}
            </optgroup>
          )}
        </select>
      </div>

      {/* Default System Prompt */}
      <div className="space-y-2">
        <label className="text-sm font-medium">Default System Prompt</label>
        <p className="text-xs text-muted-foreground">
          Applied to new chats unless overridden by a persona or custom prompt.
        </p>
        <textarea
          value={defaultSystemPrompt}
          onChange={(e) => setDefaultSystemPrompt(e.target.value)}
          rows={4}
          placeholder="e.g., You are a helpful assistant..."
          className="w-full px-3 py-2 bg-background border border-border rounded-lg text-sm focus:outline-none focus:ring-1 focus:ring-primary/50 transition-all resize-none"
        />
      </div>

      {/* Save defaults */}
      <div>
        <button
          onClick={handleSave}
          disabled={saving}
          className="px-4 py-2 text-sm rounded-lg bg-primary hover:bg-primary/90 text-primary-foreground transition-colors disabled:opacity-50 flex items-center gap-2"
        >
          {saving && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
          Save Defaults
        </button>
      </div>

      {/* Divider */}
      <div className="h-px bg-border" />

      {/* Personas */}
      <div className="space-y-3">
        <div className="flex items-center justify-between">
          <div>
            <label className="text-sm font-medium">Personas</label>
            <p className="text-xs text-muted-foreground">
              Quick-switch system prompt presets.
            </p>
          </div>
          <button
            onClick={() => setShowNewPersona(!showNewPersona)}
            className="flex items-center gap-1 px-2 py-1 text-xs rounded-lg hover:bg-accent text-muted-foreground hover:text-foreground transition-colors"
          >
            <Plus className="h-3 w-3" />
            Add
          </button>
        </div>

        {/* New persona form */}
        {showNewPersona && (
          <div className="p-3 border border-border rounded-lg space-y-2">
            <div className="flex gap-2">
              <input
                type="text"
                value={newIcon}
                onChange={(e) => setNewIcon(e.target.value)}
                placeholder="Icon"
                maxLength={2}
                className="w-12 px-2 py-1.5 bg-background border border-border rounded-lg text-sm text-center focus:outline-none focus:ring-1 focus:ring-primary/50"
              />
              <input
                type="text"
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                placeholder="Persona name"
                className="flex-1 px-2 py-1.5 bg-background border border-border rounded-lg text-sm focus:outline-none focus:ring-1 focus:ring-primary/50"
              />
            </div>
            <textarea
              value={newPrompt}
              onChange={(e) => setNewPrompt(e.target.value)}
              placeholder="System prompt for this persona..."
              rows={3}
              className="w-full px-2 py-1.5 bg-background border border-border rounded-lg text-sm focus:outline-none focus:ring-1 focus:ring-primary/50 resize-none"
            />
            <label className="flex items-center gap-2 text-sm cursor-pointer select-none">
              <input
                type="checkbox"
                checked={newGrounded}
                onChange={(e) => setNewGrounded(e.target.checked)}
                className="h-4 w-4 rounded border-border accent-primary"
              />
              <span>Grounded answers</span>
              <span className="text-xs text-muted-foreground">— restrict to project documents &amp; require citations</span>
            </label>
            <div className="flex gap-2 justify-end">
              <button
                onClick={() => setShowNewPersona(false)}
                className="px-3 py-1.5 text-xs rounded-lg hover:bg-accent transition-colors"
              >
                Cancel
              </button>
              <button
                onClick={handleAddPersona}
                disabled={!newName.trim() || !newPrompt.trim()}
                className="px-3 py-1.5 text-xs rounded-lg bg-primary hover:bg-primary/90 text-primary-foreground transition-colors disabled:opacity-50"
              >
                Add Persona
              </button>
            </div>
          </div>
        )}

        {/* Persona list */}
        <div className="space-y-1.5">
          {personas.map((persona) => (
            <div
              key={persona.id}
              className={cn(
                "flex items-center gap-2 px-3 py-2 rounded-lg text-sm",
                persona.isDefault ? "opacity-70" : "border border-border"
              )}
            >
              <span className="text-base w-6 text-center shrink-0">{persona.icon}</span>
              <span className="flex-1 truncate">{persona.name}</span>
              {persona.isDefault ? (
                <span className="text-[10px] px-1.5 py-0.5 bg-muted rounded text-muted-foreground shrink-0">
                  built-in
                </span>
              ) : (
                <button
                  onClick={() => deletePersona(persona.id)}
                  className="p-1 rounded hover:bg-destructive/10 text-muted-foreground hover:text-destructive transition-colors shrink-0"
                  title="Delete persona"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              )}
            </div>
          ))}
        </div>
      </div>
    </div>
  )
})
