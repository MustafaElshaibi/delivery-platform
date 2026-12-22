import { Injectable } from '@nestjs/common';
import { accessRefusal, DomainError } from '../../../common/errors/domain-error.js';
import { AuditLogService } from '../../../platform/audit/audit-log.service.js';
import {
  PrismaService,
  type TransactionClient,
} from '../../../platform/database/prisma.service.js';
import { FileQueries } from '../../files/files.public.js';
import type { Principal, RequestContext } from '../../identity/identity.public.js';

/** A bound on what one incident holds (superseded files not counted). */
export const EVIDENCE_PER_INCIDENT = 20;

export interface IncidentEvidenceView {
  id: string;
  incidentId: string;
  uploader: 'COURIER' | 'STAFF';
  uploadedBy: string;
  note: string | null;
  fileName: string | null;
  contentType: string;
  sizeBytes: number;
  createdAt: Date;
  supersededAt: Date | null;
  supersededBy: string | null;
  supersedeReason: string | null;
}

type Actor = { principal: Principal; ctx: RequestContext };
type Row = Awaited<ReturnType<PrismaService['deliveryIncidentEvidence']['findFirstOrThrow']>>;

const incidentNotFound = () =>
  new DomainError('NOT_FOUND', 'INCIDENT_NOT_FOUND', 'This incident does not exist.');
const evidenceNotFound = () =>
  new DomainError('NOT_FOUND', 'EVIDENCE_NOT_FOUND', 'This evidence does not exist.');

/**
 * Photos and PDF of a delivery incident (T-DELIVERY-014, D-009). The bytes live in private file
 * storage (purpose INCIDENT_EVIDENCE); this module decides who attaches and reads them: the
 * courier holding the delivery, while the incident is open and only their own files; staff with
 * deliveries.manage; staff with compensation.read read. Merchants and customers have no access.
 * Attached files are immutable; a wrong one is superseded with a reason and kept. Every staff view
 * is audited. No purge (kept with the delivery's records).
 */
@Injectable()
export class IncidentEvidenceService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly files: FileQueries,
    private readonly audit: AuditLogService,
  ) {}

  // ── The courier, by delivery ───────────────────────────────────────────────

  async courierList(courierId: string, deliveryId: string): Promise<IncidentEvidenceView[]> {
    const incident = await this.courierIncident(this.prisma, courierId, deliveryId);
    return this.views(
      await this.prisma.deliveryIncidentEvidence.findMany({
        where: { incidentId: incident.id, uploader: 'COURIER', uploadedBy: courierId },
        orderBy: { createdAt: 'asc' },
      }),
    );
  }

  async courierAttach(
    courierId: string,
    deliveryId: string,
    input: { fileId: string; note?: string },
    ctx: RequestContext,
  ): Promise<IncidentEvidenceView> {
    const incident = await this.courierIncident(this.prisma, courierId, deliveryId);
    return this.attach(incident.id, input, 'COURIER', courierId, ctx, async (tx) => {
      // Under the incident's lock: still this courier's, and still open.
      const current = await this.courierIncident(tx, courierId, deliveryId);
      if (current.status !== 'OPEN') throw incidentClosed();
    });
  }

  async courierSupersede(
    courierId: string,
    deliveryId: string,
    evidenceId: string,
    reason: string,
    ctx: RequestContext,
  ): Promise<IncidentEvidenceView> {
    const incident = await this.courierIncident(this.prisma, courierId, deliveryId);
    return this.supersede(incident.id, evidenceId, reason, courierId, ctx, async (tx, row) => {
      const current = await this.courierIncident(tx, courierId, deliveryId);
      if (current.status !== 'OPEN') throw incidentClosed();
      if (row.uploader !== 'COURIER' || row.uploadedBy !== courierId) throw evidenceNotFound();
    });
  }

  // ── Staff, by incident ─────────────────────────────────────────────────────

  async list(incidentId: string): Promise<IncidentEvidenceView[]> {
    await this.assertIncident(this.prisma, incidentId);
    return this.views(
      await this.prisma.deliveryIncidentEvidence.findMany({
        where: { incidentId },
        orderBy: { createdAt: 'asc' },
      }),
    );
  }

  async staffAttach(
    incidentId: string,
    input: { fileId: string; note?: string },
    actor: Actor,
  ): Promise<IncidentEvidenceView> {
    await this.assertIncident(this.prisma, incidentId);
    return this.attach(incidentId, input, 'STAFF', actor.principal.userId, actor.ctx);
  }

  async staffSupersede(
    incidentId: string,
    evidenceId: string,
    reason: string,
    actor: Actor,
  ): Promise<IncidentEvidenceView> {
    await this.assertIncident(this.prisma, incidentId);
    return this.supersede(incidentId, evidenceId, reason, actor.principal.userId, actor.ctx);
  }

  /** A short-lived link for a staff member; issuing it is audited (private document). */
  async download(incidentId: string, evidenceId: string, actor: Actor) {
    const row = await this.prisma.deliveryIncidentEvidence.findFirst({
      where: { id: evidenceId, incidentId },
    });
    if (!row) throw evidenceNotFound();
    const link = await this.files.privateDownload('INCIDENT_EVIDENCE', row.fileId);
    await this.audit.record({
      actorType: 'USER',
      actorId: actor.principal.userId,
      action: 'delivery.incident_evidence_viewed',
      resourceType: 'delivery_incident_evidence',
      resourceId: row.id,
      requestId: actor.ctx.requestId ?? null,
      metadata: { incidentId, uploader: row.uploader, uploadedBy: row.uploadedBy },
    });
    return link;
  }

  // ── Shared ─────────────────────────────────────────────────────────────────

  /** The incident of a delivery this courier holds; another courier's does not exist for them. */
  private async courierIncident(db: TransactionClient, courierId: string, deliveryId: string) {
    const incident = await db.deliveryIncident.findFirst({
      where: { deliveryId, delivery: { courierId } },
      select: { id: true, status: true },
    });
    if (!incident) throw accessRefusal(incidentNotFound());
    return incident;
  }

  private async assertIncident(db: TransactionClient, id: string): Promise<void> {
    const found = await db.deliveryIncident.findUnique({ where: { id }, select: { id: true } });
    if (!found) throw incidentNotFound();
  }

  private async attach(
    incidentId: string,
    input: { fileId: string; note?: string },
    uploader: 'COURIER' | 'STAFF',
    userId: string,
    ctx: RequestContext,
    check?: (tx: TransactionClient) => Promise<void>,
  ): Promise<IncidentEvidenceView> {
    // Only a finished upload of this kind by the same account.
    if (!(await this.files.isAttachable('INCIDENT_EVIDENCE', input.fileId, userId))) {
      throw new DomainError('NOT_FOUND', 'FILE_NOT_FOUND', 'File not found.');
    }
    const row = await this.prisma.$transaction(async (tx) => {
      // Serialises with the resolution and with other attachments of this incident.
      await tx.$queryRaw`SELECT id FROM delivery_incidents WHERE id = ${incidentId}::uuid FOR UPDATE`;
      await check?.(tx);
      const existing = await tx.deliveryIncidentEvidence.findUnique({
        where: { fileId: input.fileId },
      });
      if (existing) {
        // A repeated request returns what the first one attached.
        if (existing.incidentId === incidentId) return existing;
        throw new DomainError('CONFLICT', 'EVIDENCE_FILE_USED', 'This file is already attached.');
      }
      const live = await tx.deliveryIncidentEvidence.count({
        where: { incidentId, supersededAt: null },
      });
      if (live >= EVIDENCE_PER_INCIDENT) {
        throw new DomainError(
          'RULE_VIOLATION',
          'EVIDENCE_LIMIT_REACHED',
          `An incident holds at most ${EVIDENCE_PER_INCIDENT} files.`,
        );
      }
      const created = await tx.deliveryIncidentEvidence.create({
        data: {
          incidentId,
          fileId: input.fileId,
          uploader,
          uploadedBy: userId,
          note: input.note?.trim() || null,
        },
      });
      await this.record(tx, 'delivery.incident_evidence_attached', created, userId, ctx, {});
      return created;
    });
    return (await this.views([row]))[0]!;
  }

  private async supersede(
    incidentId: string,
    evidenceId: string,
    reason: string,
    userId: string,
    ctx: RequestContext,
    check?: (tx: TransactionClient, row: Row) => Promise<void>,
  ): Promise<IncidentEvidenceView> {
    const why = reason.trim();
    if (why.length < 3) {
      throw new DomainError('INVALID_INPUT', 'REASON_REQUIRED', 'Say what is wrong with it.');
    }
    const row = await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM delivery_incidents WHERE id = ${incidentId}::uuid FOR UPDATE`;
      const before = await tx.deliveryIncidentEvidence.findFirst({
        where: { id: evidenceId, incidentId },
      });
      if (!before) throw evidenceNotFound();
      await check?.(tx, before);
      const changed = await tx.deliveryIncidentEvidence.updateMany({
        where: { id: evidenceId, supersededAt: null },
        data: { supersededAt: new Date(), supersededBy: userId, supersedeReason: why },
      });
      if (changed.count !== 1) {
        throw new DomainError(
          'CONFLICT',
          'EVIDENCE_ALREADY_SUPERSEDED',
          'This file is already marked as wrong.',
        );
      }
      const after = await tx.deliveryIncidentEvidence.findUniqueOrThrow({
        where: { id: evidenceId },
      });
      await this.record(tx, 'delivery.incident_evidence_superseded', after, userId, ctx, {
        reason: why,
      });
      return after;
    });
    return (await this.views([row]))[0]!;
  }

  private async views(rows: Row[]): Promise<IncidentEvidenceView[]> {
    const facts = await this.files.facts(
      'INCIDENT_EVIDENCE',
      rows.map((r) => r.fileId),
    );
    return rows.map((r) => {
      const file = facts.get(r.fileId);
      return {
        id: r.id,
        incidentId: r.incidentId,
        uploader: r.uploader,
        uploadedBy: r.uploadedBy,
        note: r.note,
        fileName: file?.originalName ?? null,
        contentType: file?.contentType ?? '',
        sizeBytes: file?.sizeBytes ?? 0,
        createdAt: r.createdAt,
        supersededAt: r.supersededAt,
        supersededBy: r.supersededBy,
        supersedeReason: r.supersedeReason,
      };
    });
  }

  private record(
    tx: TransactionClient,
    action: string,
    row: Row,
    userId: string,
    ctx: RequestContext,
    extra: Record<string, string>,
  ) {
    return this.audit.record(
      {
        actorType: 'USER',
        actorId: userId,
        action,
        resourceType: 'delivery_incident_evidence',
        resourceId: row.id,
        requestId: ctx.requestId ?? null,
        metadata: { incidentId: row.incidentId, fileId: row.fileId, ...extra },
      },
      tx,
    );
  }
}

function incidentClosed(): DomainError {
  return new DomainError(
    'CONFLICT',
    'INCIDENT_ALREADY_RESOLVED',
    'This incident is resolved. Send it to support instead.',
  );
}
