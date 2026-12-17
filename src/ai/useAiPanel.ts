import { create } from 'zustand'

export const useAiPanel = create<{ open: boolean; toggle: () => void; setOpen: (o: boolean) => void }>((set) => ({
  open: false,
  toggle: () => set((s) => ({ open: !s.open })),
  setOpen: (open) => set({ open }),
}))
