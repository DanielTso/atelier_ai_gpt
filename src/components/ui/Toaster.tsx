"use client"

import { Toaster as SonnerToaster } from "sonner"

export function Toaster() {
  return (
    <SonnerToaster
      position="bottom-right"
      toastOptions={{
        classNames: {
          toast: "bg-popover border border-border text-foreground shadow-lg rounded-lg",
          title: "text-sm font-medium",
          description: "text-sm text-muted-foreground",
          success: "bg-success/10 border-success/20 text-success",
          error: "bg-destructive/10 border-destructive/20 text-destructive",
          info: "bg-primary/10 border-primary/20 text-foreground",
        },
      }}
    />
  )
}
