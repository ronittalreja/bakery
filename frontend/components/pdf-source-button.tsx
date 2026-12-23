"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { FileText, Loader2 } from "lucide-react";
import { useToast } from "@/hooks/use-toast";
import { getAuthToken } from "@/hooks/use-auth";

export type PdfDocType = "invoices" | "credit-notes" | "ros-receipts";

// Fetches the original PDF from the store's mailbox (IMAP) and shows it in a
// popup. Documents not ingested from email return source_unavailable.
export function PdfSourceButton({ type, id, title }: { type: PdfDocType; id: number; title?: string }) {
  const [loading, setLoading] = useState(false);
  const [blobUrl, setBlobUrl] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const { toast } = useToast();

  const openPdf = async (e: React.MouseEvent) => {
    e.stopPropagation();
    const token = getAuthToken();
    if (!token) return;
    setLoading(true);
    try {
      const res = await fetch(
        `${process.env.NEXT_PUBLIC_API_URL || "http://localhost:5000"}/api/documents/${type}/${id}/file`,
        { headers: { Authorization: `Bearer ${token}` } }
      );
      if (!res.ok) {
        let code: string | null = null;
        try { code = (await res.json())?.code || null; } catch { /* non-JSON error */ }
        toast({
          title: "Source unavailable",
          description: code === "source_unavailable"
            ? "This document wasn't ingested from email — no mailbox copy exists."
            : "Couldn't load the document.",
          variant: "destructive",
        });
        return;
      }
      const blob = await res.blob();
      setBlobUrl(URL.createObjectURL(blob));
      setOpen(true);
    } catch {
      toast({ title: "Failed to load PDF", variant: "destructive" });
    } finally {
      setLoading(false);
    }
  };

  return (
    <>
      <Button
        variant="ghost"
        size="sm"
        className="h-7 w-7 p-0"
        onClick={openPdf}
        disabled={loading}
        title="View source PDF"
      >
        {loading ? <Loader2 className="h-4 w-4 animate-spin" /> : <FileText className="h-4 w-4" />}
      </Button>
      <Dialog
        open={open}
        onOpenChange={(o) => {
          setOpen(o);
          if (!o && blobUrl) {
            URL.revokeObjectURL(blobUrl);
            setBlobUrl(null);
          }
        }}
      >
        <DialogContent className="max-w-5xl h-[90vh] flex flex-col">
          <DialogHeader>
            <DialogTitle>{title || "Source PDF"}</DialogTitle>
          </DialogHeader>
          {blobUrl && (
            <iframe src={blobUrl} className="flex-1 w-full rounded border bg-slate-100" title="Source PDF" />
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}
