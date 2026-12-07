import React, { useState, useEffect, useMemo } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { BookOpen, Download, FileText, X, ChevronRight, CheckCircle2 } from 'lucide-react';
import { cn } from './ui/primitives';
import {
  GUIDE_BOOK_CHAPTERS,
  GUIDE_BOOK_META,
  triggerGuideBookDownload,
} from '../utils/guideBookContent';

export const GuideBookModal = ({ isOpen, onClose, initialSectionId = null }) => {
  const [activeId, setActiveId] = useState(
    () => initialSectionId || GUIDE_BOOK_CHAPTERS[0].id
  );
  const [downloadedFmt, setDownloadedFmt] = useState(null);

  useEffect(() => {
    if (isOpen && initialSectionId) {
      const exists = GUIDE_BOOK_CHAPTERS.some((c) => c.id === initialSectionId);
      if (exists) setActiveId(initialSectionId);
    }
  }, [isOpen, initialSectionId]);

  const activeChapter = useMemo(
    () => GUIDE_BOOK_CHAPTERS.find((c) => c.id === activeId) || GUIDE_BOOK_CHAPTERS[0],
    [activeId]
  );

  const handleDownloadMd = () => {
    triggerGuideBookDownload('md');
    setDownloadedFmt('md');
    setTimeout(() => setDownloadedFmt(null), 2200);
  };

  return (
    <Dialog.Root open={isOpen} onOpenChange={(open) => !open && onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-[120] bg-black/70 animate-in fade-in duration-150" />
        <Dialog.Content
          data-testid="guide-book-modal"
          className="fixed inset-2 sm:inset-auto sm:left-1/2 sm:top-1/2 sm:-translate-x-1/2 sm:-translate-y-1/2 z-[125] sm:w-[94vw] sm:max-w-5xl sm:h-[86vh] bg-surface border border-border rounded-2xl shadow-2xl flex flex-col overflow-hidden focus:outline-none"
        >
          {/* Compact Sticky Header */}
          <div className="shrink-0 flex flex-wrap items-center justify-between gap-2.5 px-4 sm:px-5 py-3 border-b border-border bg-surface">
            <div className="flex items-center gap-2.5 min-w-0">
              <div className="w-8 h-8 rounded-xl bg-accent/10 border border-accent/25 text-accent flex items-center justify-center shrink-0">
                <BookOpen size={16} />
              </div>
              <div className="min-w-0">
                <Dialog.Title className="text-sm sm:text-base font-bold text-text truncate">
                  {GUIDE_BOOK_META.shortTitle}
                </Dialog.Title>
                <Dialog.Description className="text-[11px] text-dim truncate">
                  Tutorials, worked Multi-R examples, conditional widgets &amp; exchange safety
                </Dialog.Description>
              </div>
            </div>

            <div className="flex items-center gap-2 shrink-0">
              <a
                href={GUIDE_BOOK_META.staticHtmlPath}
                download={`${GUIDE_BOOK_META.fileBaseName}.html`}
                data-testid="guide-book-download-html"
                onClick={() => {
                  setDownloadedFmt('html');
                  setTimeout(() => setDownloadedFmt(null), 2200);
                }}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 min-h-[36px] rounded-xl bg-accent text-white text-xs font-semibold hover:bg-accent/90 transition-colors whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
              >
                {downloadedFmt === 'html' ? <CheckCircle2 size={14} /> : <Download size={14} />}
                <span>{downloadedFmt === 'html' ? 'Downloaded' : 'Download HTML / PDF'}</span>
              </a>

              <button
                type="button"
                onClick={handleDownloadMd}
                data-testid="guide-book-download-md"
                className="inline-flex items-center gap-1.5 px-2.5 py-1.5 min-h-[36px] rounded-xl border border-border text-xs font-semibold text-dim hover:text-text hover:border-accent/40 transition-colors whitespace-nowrap cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
              >
                {downloadedFmt === 'md' ? <CheckCircle2 size={13} className="text-green" /> : <FileText size={13} />}
                <span className="hidden sm:inline">{downloadedFmt === 'md' ? 'Saved .md' : 'Markdown (.md)'}</span>
                <span className="sm:hidden">.md</span>
              </button>

              <Dialog.Close asChild>
                <button
                  type="button"
                  aria-label="Close Guide Book"
                  className="w-8 h-8 rounded-lg flex items-center justify-center text-dim hover:text-text hover:bg-white/[0.05] transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                >
                  <X size={16} />
                </button>
              </Dialog.Close>
            </div>
          </div>

          {/* Mobile Horizontal Chapter Selector */}
          <div className="md:hidden shrink-0 flex items-center gap-1.5 px-3 py-2 border-b border-border/60 overflow-x-auto bg-background/40">
            {GUIDE_BOOK_CHAPTERS.map((ch) => {
              const active = ch.id === activeChapter.id;
              return (
                <button
                  key={ch.id}
                  type="button"
                  onClick={() => setActiveId(ch.id)}
                  className={cn(
                    'px-2.5 py-1.5 rounded-lg text-xs font-semibold whitespace-nowrap shrink-0 transition-colors cursor-pointer',
                    active
                      ? 'bg-accent text-white'
                      : 'text-dim hover:text-text hover:bg-white/[0.04]'
                  )}
                >
                  {ch.number}. {ch.title.split(':')[0].split('&')[0].trim()}
                </button>
              );
            })}
          </div>

          {/* Main Split Reader: Sidebar TOC (Desktop) + Active Chapter Pane */}
          <div className="flex-1 min-h-0 flex overflow-hidden">
            <aside className="hidden md:flex flex-col w-64 shrink-0 border-r border-border bg-background/30 p-3 overflow-y-auto">
              <div className="text-[11px] font-semibold text-dim px-2.5 pb-2">
                Chapters
              </div>
              <nav className="flex flex-col gap-1" aria-label="Guide Book Chapters">
                {GUIDE_BOOK_CHAPTERS.map((ch) => {
                  const active = ch.id === activeChapter.id;
                  return (
                    <button
                      key={ch.id}
                      type="button"
                      onClick={() => setActiveId(ch.id)}
                      className={cn(
                        'w-full text-left px-2.5 py-2 rounded-xl text-xs transition-colors flex items-start gap-2 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent',
                        active
                          ? 'bg-accent/12 text-text font-semibold'
                          : 'text-dim hover:text-text hover:bg-white/[0.04]'
                      )}
                    >
                      <span className={cn('font-mono tabular-nums text-[11px] mt-0.5 shrink-0', active ? 'text-accent font-bold' : 'text-dim/70')}>
                        {ch.number}
                      </span>
                      <span className="leading-snug flex-1">{ch.title}</span>
                      {active && <ChevronRight size={13} className="text-accent shrink-0 mt-0.5" />}
                    </button>
                  );
                })}
              </nav>

              <div className="mt-auto pt-4 border-t border-border/50 px-2 text-[11px] text-dim leading-relaxed">
                Tip: Open the downloaded HTML file in your browser and click{' '}
                <span className="text-text font-medium">Print / Save as PDF</span> for an offline copy.
              </div>
            </aside>

            <div className="flex-1 min-w-0 overflow-y-auto p-4 sm:p-6 space-y-6">
              <div className="pb-4 border-b border-border/50">
                <div className="text-xs font-mono text-accent font-semibold">
                  Chapter {activeChapter.number}
                </div>
                <h2 className="text-lg sm:text-xl font-bold text-text tracking-tight mt-0.5">
                  {activeChapter.title}
                </h2>
                <p className="text-xs sm:text-sm text-dim mt-1.5 leading-relaxed">
                  {activeChapter.summary}
                </p>
              </div>

              {activeChapter.sections.map((sec) => (
                <section key={sec.heading} className="space-y-3">
                  <h3 className="text-sm sm:text-base font-bold text-text">
                    {sec.heading}
                  </h3>

                  {Array.isArray(sec.paragraphs) &&
                    sec.paragraphs.map((p, idx) => (
                      <p key={idx} className="text-xs sm:text-[13.5px] text-text/90 leading-relaxed">
                        {p}
                      </p>
                    ))}

                  {Array.isArray(sec.steps) && (
                    <ol className="list-decimal pl-5 space-y-1.5 text-xs sm:text-[13.5px] text-text/90 leading-relaxed">
                      {sec.steps.map((step, idx) => (
                        <li key={idx}>{step}</li>
                      ))}
                    </ol>
                  )}

                  {sec.table && (
                    <div className="overflow-x-auto border border-border rounded-xl">
                      <table className="w-full text-left border-collapse text-xs font-mono tabular-nums">
                        <thead>
                          <tr className="bg-background/60 border-b border-border text-dim font-sans">
                            {sec.table.columns.map((col) => (
                              <th key={col} className="py-2 px-3 font-semibold whitespace-nowrap">
                                {col}
                              </th>
                            ))}
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-border/40 font-sans">
                          {sec.table.rows.map((row, rIdx) => (
                            <tr key={rIdx} className="hover:bg-white/[0.02]">
                              {row.map((cell, cIdx) => (
                                <td
                                  key={cIdx}
                                  className={cn(
                                    'py-2 px-3 align-top leading-snug',
                                    cIdx === 0 ? 'font-semibold text-text whitespace-nowrap' : 'text-text/85'
                                  )}
                                >
                                  {cell}
                                </td>
                              ))}
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}

                  {sec.example && (
                    <div className="p-3.5 sm:p-4 rounded-xl bg-background/50 border border-border space-y-2.5">
                      <div>
                        <div className="text-xs sm:text-[13px] font-bold text-text">
                          {sec.example.title}
                        </div>
                        <div className="text-[11px] font-mono tabular-nums text-dim mt-0.5">
                          {sec.example.meta}
                        </div>
                      </div>
                      <div className="overflow-x-auto border border-border/60 rounded-lg bg-surface">
                        <table className="w-full text-left border-collapse text-xs tabular-nums">
                          <thead>
                            <tr className="bg-background/60 border-b border-border/60 text-dim">
                              {sec.example.columns.map((col) => (
                                <th key={col} className="py-2 px-3 font-semibold whitespace-nowrap">
                                  {col}
                                </th>
                              ))}
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-border/40">
                            {sec.example.rows.map((row, rIdx) => (
                              <tr key={rIdx}>
                                {row.map((cell, cIdx) => (
                                  <td
                                    key={cIdx}
                                    className={cn(
                                      'py-2 px-3 align-top leading-snug',
                                      cIdx === 0 ? 'font-medium text-text' : 'font-mono text-text/90'
                                    )}
                                  >
                                    {cell}
                                  </td>
                                ))}
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                      {sec.example.note && (
                        <p className="text-[11.5px] text-dim leading-relaxed">
                          <span className="font-semibold text-text/90">Note:</span> {sec.example.note}
                        </p>
                      )}
                    </div>
                  )}
                </section>
              ))}
            </div>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
};
