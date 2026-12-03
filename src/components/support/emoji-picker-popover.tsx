"use client";

import { useMemo, useState } from "react";
import { Smile } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { cn } from "@/lib/utils";

type EmojiEntry = {
  char: string;
  label: string;
  keywords: string;
};

type EmojiCategory = {
  id: string;
  label: string;
  icon: string;
  items: readonly EmojiEntry[];
};

const EMOJI_CATEGORIES: readonly EmojiCategory[] = [
  {
    id: "smileys",
    label: "Smileys",
    icon: "😀",
    items: [
      { char: "😀", label: "grinning face", keywords: "smile happy" },
      { char: "😊", label: "smiling face with smiling eyes", keywords: "happy warm" },
      { char: "🙂", label: "slightly smiling face", keywords: "ok polite" },
      { char: "😄", label: "grinning face with smiling eyes", keywords: "joy" },
      { char: "🙏", label: "folded hands", keywords: "please thank you namaste" },
      { char: "🤝", label: "handshake", keywords: "agree deal thanks" },
      { char: "😕", label: "confused face", keywords: "confused unsure" },
      { char: "😟", label: "worried face", keywords: "concern issue" },
      { char: "😔", label: "pensive face", keywords: "sorry sad" },
      { char: "😮", label: "face with open mouth", keywords: "surprise" },
      { char: "🤔", label: "thinking face", keywords: "checking think" },
      { char: "😅", label: "grinning face with sweat", keywords: "oops relief" },
    ],
  },
  {
    id: "gestures",
    label: "Gestures",
    icon: "👍",
    items: [
      { char: "👍", label: "thumbs up", keywords: "yes approve ok good" },
      { char: "👎", label: "thumbs down", keywords: "no issue" },
      { char: "👌", label: "OK hand", keywords: "perfect fine" },
      { char: "👏", label: "clapping hands", keywords: "great congrats" },
      { char: "🙌", label: "raising hands", keywords: "awesome resolved" },
      { char: "👋", label: "waving hand", keywords: "hello hi bye" },
      { char: "✌️", label: "victory hand", keywords: "peace" },
      { char: "👀", label: "eyes", keywords: "looking checking" },
    ],
  },
  {
    id: "work",
    label: "Support",
    icon: "🎵",
    items: [
      { char: "✅", label: "check mark button", keywords: "done verified fixed settled" },
      { char: "⚠️", label: "warning", keywords: "alert caution error" },
      { char: "❌", label: "cross mark", keywords: "failed rejected wrong" },
      { char: "⏳", label: "hourglass not done", keywords: "pending waiting" },
      { char: "🔍", label: "magnifying glass", keywords: "investigating search" },
      { char: "🛠️", label: "hammer and wrench", keywords: "fix bug working" },
      { char: "💳", label: "credit card", keywords: "payment payout billing" },
      { char: "💰", label: "money bag", keywords: "wallet balance royalty" },
      { char: "🎵", label: "musical note", keywords: "music audio track release" },
      { char: "🎧", label: "headphone", keywords: "support listen audio" },
      { char: "📎", label: "paperclip", keywords: "attachment file document" },
      { char: "📄", label: "page facing up", keywords: "document pdf invoice" },
      { char: "🔒", label: "locked", keywords: "private secure" },
      { char: "🚀", label: "rocket", keywords: "live launch fast" },
      { char: "🎉", label: "party popper", keywords: "celebrate solved" },
      { char: "❤️", label: "red heart", keywords: "love appreciation" },
    ],
  },
];

/**
 * Description: Offline accessible Unicode emoji picker popover for live support chat composer.
 * Input: Selection callback `onSelect(emoji)`, `disabled` flag, and optional className.
 * Output: Accessible trigger button + searchable popover grid inserting emojis at cursor.
 * Use case: Support ticket real-time chat composer across Platform, Tenant, and Customer panels.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-03
 * Last modified: 2026-12-03
 */
export function EmojiPickerPopover({
  onSelect,
  disabled = false,
  className,
}: {
  onSelect: (emoji: string) => void;
  disabled?: boolean;
  className?: string;
}) {
  const [open, setOpen]       = useState(false);
  const [search, setSearch]   = useState("");
  const [tabId, setTabId]     = useState<string>(EMOJI_CATEGORIES[0]!.id);

  const visibleEmojis = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (q) {
      return EMOJI_CATEGORIES.flatMap((cat) => cat.items).filter(
        (item) => item.label.toLowerCase().includes(q) || item.keywords.toLowerCase().includes(q),
      );
    }
    return EMOJI_CATEGORIES.find((c) => c.id === tabId)?.items ?? EMOJI_CATEGORIES[0]!.items;
  }, [search, tabId]);

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          disabled={disabled}
          aria-label="Insert emoji"
          className={cn("size-9 shrink-0 rounded-md text-fg-muted hover:text-fg", className)}
        >
          <Smile aria-hidden="true" className="size-4" />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="start" side="top" className="w-72 p-2.5">
        <div className="flex flex-col gap-2">
          <Input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search emojis..."
            aria-label="Search emojis"
            className="h-8 text-xs"
          />
          {!search.trim() ? (
            <div role="tablist" aria-label="Emoji categories" className="flex gap-1 border-b border-border pb-1.5">
              {EMOJI_CATEGORIES.map((cat) => (
                <button
                  key={cat.id}
                  type="button"
                  role="tab"
                  aria-selected={tabId === cat.id}
                  onClick={() => setTabId(cat.id)}
                  className={cn(
                    "flex-1 rounded px-2 py-1 text-xs font-medium transition-colors",
                    tabId === cat.id
                      ? "bg-accent text-accent-foreground"
                      : "text-fg-muted hover:bg-accent/50",
                  )}
                >
                  <span aria-hidden="true" className="mr-1">{cat.icon}</span>
                  {cat.label}
                </button>
              ))}
            </div>
          ) : null}

          <div className="grid max-h-44 grid-cols-6 gap-1 overflow-y-auto py-0.5">
            {visibleEmojis.length === 0 ? (
              <p className="col-span-6 py-4 text-center text-xs text-fg-muted">No emojis match.</p>
            ) : (
              visibleEmojis.map((entry) => (
                <button
                  key={`${entry.char}-${entry.label}`}
                  type="button"
                  aria-label={entry.label}
                  onClick={() => {
                    onSelect(entry.char);
                    setOpen(false);
                  }}
                  className="grid size-9 place-items-center rounded-md text-lg transition-colors hover:bg-accent focus-visible:outline-2 focus-visible:outline-ring"
                >
                  {entry.char}
                </button>
              ))
            )}
          </div>
        </div>
      </PopoverContent>
    </Popover>
  );
}
