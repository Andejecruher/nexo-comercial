'use client';

import { ExportButton } from '@/components/ciudadanos/ExportButton';
import { PaginationControls } from '@/components/shared/catalogs/PaginationControls';
import { CitizenFilters } from '@/components/ciudadanos/CitizenFilters';
import { CitizenForm } from '@/components/ciudadanos/CitizenForm';
import { CitizenTable } from '@/components/shared/citizens/CitizenTable';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { useCitizens } from '@/hooks/ciudadanos/useCitizens';
import { usePermissions } from '@/hooks/shared/usePermissions';
import { useTags } from '@/hooks/shared/useTags';
import { adminUsersApi, type PanelUserDto } from '@/lib/shared/admin-users-api';
import { citizensApi, type Citizen } from '@/lib/shared/citizens-api';
import { Plus } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';

export function CitizensView() {
  const citizensState = useCitizens();
  const { can } = usePermissions();
  const { tags } = useTags({ pageSize: 100 });
  const canViewAgents = can('users.view');
  const [agents, setAgents] = useState<PanelUserDto[]>([]);
  const [editor, setEditor] = useState<{ citizen?: Citizen }>();
  const editorTrigger = useRef<HTMLElement>(null);
  const [deleting, setDeleting] = useState<Citizen | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!canViewAgents) return;
    let active = true;
    void adminUsersApi.list().then(
      (res) => {
        if (active && res.ok) setAgents(res.data.users);
      },
      () => {
        if (active) setAgents([]);
      },
    );
    return () => {
      active = false;
    };
  }, [canViewAgents]);

  const visibleAgents = useMemo(() => (canViewAgents ? agents : []), [canViewAgents, agents]);
  const agentsMap = useMemo(
    () => new Map(visibleAgents.map((agent) => [agent.id, agent])),
    [visibleAgents],
  );
  const openEdit = (citizen: Citizen) => {
    editorTrigger.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setEditor({ citizen });
  };
  const finishEdit = (saved?: Citizen) => {
    setEditor(undefined);
    if (!saved) return;
    if (editor?.citizen) {
      citizensState.updateCitizenLocally(saved);
      toast.success('Contacto actualizado');
    } else {
      void citizensState.refresh();
      toast.success('Contacto creado');
    }
  };
  const remove = async () => {
    if (!deleting || busy) return;
    setBusy(true);
    try {
      const result = await citizensApi.remove(deleting.id);
      if (!result.ok) {
        toast.error('No se pudo eliminar el contacto', { description: result.message });
        return;
      }
      citizensState.removeCitizenLocally(deleting.id);
      setDeleting(null);
      toast.success('Contacto eliminado');
    } catch {
      toast.error('No se pudo eliminar el contacto');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="h-full min-w-0 overflow-x-hidden overflow-y-auto">
      <div className="min-w-0 space-y-5 p-4 sm:p-6">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h1 className="text-xl font-black text-foreground">Contactos</h1>
            <p className="text-sm text-muted-foreground mt-1">
              {citizensState.totalCount} contactos en la página actual
            </p>
          </div>

          <div className="flex w-full flex-wrap items-center gap-2 sm:w-auto">
            <Button
              variant="outline"
              className="max-sm:flex-1"
              onClick={citizensState.clearSelection}
            >
              Limpiar selección ({citizensState.selectedCitizenIds.length})
            </Button>
            <Button variant="outline" className="max-sm:flex-1" onClick={citizensState.refresh}>
              Actualizar
            </Button>
            <ExportButton
              module="citizens"
              filters={{
                search: citizensState.filters.search || undefined,
                phone: citizensState.filters.phone || undefined,
                leadStatus: citizensState.filters.leadStatus,
                asentamientoId: citizensState.filters.asentamientoId,
                codigoPostal: citizensState.filters.codigoPostal,
              }}
            />
            {can('ciudadanos.create') && (
              <Button
                className="max-sm:flex-1"
                onClick={(event) => {
                  editorTrigger.current = event.currentTarget;
                  setEditor({});
                }}
              >
                <Plus aria-hidden="true" />
                Nuevo contacto
              </Button>
            )}
          </div>
        </div>

        <CitizenFilters
          search={citizensState.filters.search}
          phone={citizensState.filters.phone}
          leadStatus={citizensState.filters.leadStatus}
          crmStage={citizensState.filters.crmStage}
          assignedUserId={citizensState.filters.assignedUserId}
          tagIds={citizensState.filters.tagIds}
          asentamientoId={citizensState.filters.asentamientoId}
          codigoPostal={citizensState.filters.codigoPostal}
          selectedCitizenIds={citizensState.selectedCitizenIds}
          tags={tags}
          agents={visibleAgents}
          onSearchChange={citizensState.setSearch}
          onLeadStatusChange={citizensState.setLeadStatus}
          onCrmStageChange={citizensState.setCrmStage}
          onAssignedUserIdChange={citizensState.setAssignedUserId}
          onTagIdsChange={citizensState.setTagIds}
          onPostalAreaChange={citizensState.setPostalArea}
          onClear={citizensState.clearFilters}
        />

        <CitizenTable
          citizens={citizensState.citizens}
          loading={citizensState.loading}
          agentsMap={agentsMap}
          selectedCitizenIds={citizensState.selectedCitizenIds}
          onToggleCitizen={citizensState.toggleCitizenSelection}
          onToggleSelectAll={citizensState.toggleSelectAllCurrentPage}
          onEdit={can('ciudadanos.update') ? openEdit : undefined}
          onDelete={can('ciudadanos.delete') ? setDeleting : undefined}
          emptyMessage="No hay contactos para los filtros seleccionados"
        />

        <PaginationControls
          currentPage={citizensState.currentPage}
          hasNextPage={citizensState.hasNextPage}
          hasPreviousPage={citizensState.hasPreviousPage}
          totalCount={citizensState.totalCount}
          loading={citizensState.loading}
          onNext={citizensState.nextPage}
          onPrevious={citizensState.previousPage}
          onFirst={citizensState.firstPage}
        />

        {/* <CitizenWhatsAppPanel selectedCitizenIds={citizensState.selectedCitizenIds} /> */}
      </div>
      <Dialog
        open={Boolean(editor)}
        onOpenChange={(open) => {
          if (!open && !busy) setEditor(undefined);
        }}
      >
        <DialogContent
          className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-2xl"
          showCloseButton={!busy}
          onCloseAutoFocus={(event) => {
            if (!editorTrigger.current?.isConnected) return;
            event.preventDefault();
            editorTrigger.current.focus();
          }}
        >
          <DialogHeader>
            <DialogTitle>{editor?.citizen ? 'Editar contacto' : 'Nuevo contacto'}</DialogTitle>
            <DialogDescription>
              {editor?.citizen
                ? 'Actualiza los datos de contacto, seguimiento y dirección.'
                : 'El teléfono es obligatorio. Puedes completar los demás datos más adelante.'}
            </DialogDescription>
          </DialogHeader>
          {editor && (
            <CitizenForm
              citizen={editor.citizen}
              agents={visibleAgents}
              busy={busy}
              onBusyChange={setBusy}
              onCancel={() => setEditor(undefined)}
              onSaved={finishEdit}
            />
          )}
        </DialogContent>
      </Dialog>
      <AlertDialog
        open={Boolean(deleting)}
        onOpenChange={(open) => {
          if (!open && !busy) setDeleting(null);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Eliminar contacto</AlertDialogTitle>
            <AlertDialogDescription>
              ¿Estás seguro de que deseas eliminar al contacto{' '}
              {[deleting?.name, deleting?.lastName].filter(Boolean).join(' ') || deleting?.phone}?
              Esta acción no se puede deshacer.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={busy}>Cancelar</AlertDialogCancel>
            <AlertDialogAction
              disabled={busy}
              onClick={(event) => {
                event.preventDefault();
                void remove();
              }}
            >
              {busy ? 'Eliminando…' : 'Eliminar'}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
