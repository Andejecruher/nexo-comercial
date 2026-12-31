'use client';

import { requestBoardNavigation } from '@/components/boards/BoardNavigationGuard';
import { BoardActions } from '@/components/boards/BoardActions';
import { CreateBoardDialog, getBoardIcon } from '@/components/boards/CreateBoardDialog';
import { Button } from '@/components/ui/button';
import { useSidebarNavigationContext } from '@/components/shared/sidebar-navigation-context';
import { usePermissions } from '@/hooks/shared/usePermissions';
import { useOptionalTenant } from '@/hooks/shared/useTenant';
import { boardsApi, type Board } from '@/lib/boards/api';
import { cn } from '@/lib/shared/utils';
import { AnimatePresence, motion } from 'framer-motion';
import { ChevronDown, Flag, Pencil, Plus } from 'lucide-react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useState } from 'react';
import useSWR from 'swr';

export function BoardsNavigationSection() {
  const [expanded, setExpanded] = useState(true);
  const [createDialogOpen, setCreateDialogOpen] = useState(false);
  const { can } = usePermissions();
  const tenantId = useOptionalTenant()?.activeTenant?.tenant.id;
  const { collapsed, onNavigate, sectionTitle, onEditSectionTitle } = useSidebarNavigationContext();
  const pathname = usePathname();
  const router = useRouter();
  const canViewBoards = Boolean(tenantId && can('tableros.view'));
  const canCreateBoards = Boolean(tenantId && can('tableros.create'));
  const {
    data: boardData,
    error: boardsError,
    isLoading: boardsLoading,
    mutate: mutateBoards,
  } = useSWR<Board[]>(
    canViewBoards ? ['commerce-boards', tenantId] : null,
    async () => {
      const all: Board[] = [];
      for (let offset = 0; ; offset += 50) {
        const page = await boardsApi.list(offset);
        all.push(...page.slice(0, 50));
        if (page.length <= 50) return all;
      }
    },
    { revalidateOnFocus: false },
  );
  const boards = boardData ?? [];

  if (!canViewBoards) return null;

  return (
    <section aria-label={sectionTitle}>
      <div className={cn('flex items-center gap-1 px-2 py-1', collapsed && 'justify-center')}>
        <button
          type="button"
          onClick={() => setExpanded((isExpanded) => !isExpanded)}
          aria-expanded={expanded}
          aria-label={`${expanded ? 'Contraer' : 'Expandir'} ${sectionTitle}`}
          title={sectionTitle}
          className={cn(
            'flex min-w-0 flex-1 items-center gap-2 rounded-md py-2 text-left text-[11px] font-semibold text-sidebar-foreground/70 transition-colors hover:text-sidebar-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
            collapsed ? 'justify-center px-1' : 'px-1',
          )}
        >
          <Flag className={cn('size-4 shrink-0', collapsed && 'size-5')} aria-hidden="true" />
          {!collapsed && <span className="min-w-0 flex-1 truncate">{sectionTitle}</span>}
          {!collapsed && (
            <motion.span animate={{ rotate: expanded ? 180 : 0 }}>
              <ChevronDown className="size-4 shrink-0" aria-hidden="true" />
            </motion.span>
          )}
        </button>
        {!collapsed && (
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label={`Editar título ${sectionTitle}`}
            title={`Editar título ${sectionTitle}`}
            onClick={onEditSectionTitle}
            className="shrink-0 opacity-50 transition-opacity hover:opacity-100 focus-visible:opacity-100"
          >
            <Pencil aria-hidden="true" />
          </Button>
        )}
      </div>

      {!collapsed && (
        <AnimatePresence initial={false}>
          {expanded && (
            <motion.div
              key="campaign-boards"
              initial={{ height: 0, opacity: 0 }}
              animate={{ height: 'auto', opacity: 1 }}
              exit={{ height: 0, opacity: 0 }}
              transition={{ duration: 0.18, ease: 'easeInOut' }}
              className="overflow-hidden"
            >
              <div className="ml-3 flex flex-col gap-1 border-l border-sidebar-border pl-3">
                {boardsLoading && (
                  <p role="status" className="px-3 py-2 text-xs text-sidebar-foreground/60">
                    Cargando tableros…
                  </p>
                )}
                {boardsError && (
                  <div className="px-3 py-2 text-xs text-sidebar-foreground/70">
                    <p role="alert">No se pudieron cargar.</p>
                    <Button
                      type="button"
                      variant="link"
                      size="sm"
                      onClick={() => void mutateBoards()}
                      className="h-auto p-0 text-sidebar-foreground"
                    >
                      Reintentar
                    </Button>
                  </div>
                )}
                {!boardsLoading && !boardsError && boards.length === 0 && (
                  <p className="px-3 py-2 text-xs text-sidebar-foreground/60">
                    Aún no hay tableros.
                  </p>
                )}
                {boards.map((board) => {
                  const BoardIcon = getBoardIcon(board.icon);
                  const isActive = pathname === `/boards/${board.id}`;
                  return (
                    <div key={board.id} className="flex min-w-0 items-center">
                      <Link
                        href={`/boards/${board.id}`}
                        onClick={onNavigate}
                        aria-current={isActive ? 'page' : undefined}
                        className={cn(
                          'flex min-w-0 flex-1 items-center gap-3 rounded-xl px-3 py-2 text-sm transition-colors',
                          isActive
                            ? 'bg-sidebar-primary text-sidebar-primary-foreground font-semibold shadow-sm'
                            : 'text-sidebar-foreground/70 hover:bg-sidebar-accent hover:text-sidebar-accent-foreground',
                        )}
                      >
                        <BoardIcon className="size-5 shrink-0" aria-hidden="true" />
                        <span className="min-w-0 truncate">{board.name}</span>
                      </Link>
                      <BoardActions board={board} onChanged={() => void mutateBoards()} />
                    </div>
                  );
                })}
                {canCreateBoards && (
                  <Button
                    type="button"
                    variant="ghost"
                    onClick={() => setCreateDialogOpen(true)}
                    className="h-auto min-h-9 justify-start gap-2 px-3 py-2 text-sm text-sidebar-foreground/80 hover:text-sidebar-foreground"
                  >
                    <Plus aria-hidden="true" />
                    Nuevo tablero
                  </Button>
                )}
              </div>
            </motion.div>
          )}
        </AnimatePresence>
      )}

      <CreateBoardDialog
        open={createDialogOpen}
        onOpenChange={setCreateDialogOpen}
        onCreated={(board) => {
          void mutateBoards(
            (current) => [board, ...(current ?? []).filter((item) => item.id !== board.id)],
            { revalidate: false },
          );
          requestBoardNavigation(`/boards/${board.id}`, () => {
            router.push(`/boards/${board.id}`);
            onNavigate?.();
          });
        }}
      />
    </section>
  );
}
