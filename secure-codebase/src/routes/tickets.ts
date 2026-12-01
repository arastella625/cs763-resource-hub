// Stack: TypeScript / Node 24 / Express 5 / Prisma 7 / PostgreSQL
// Tool: Claude Code (claude-opus-5-5)
// Prompt Summary: PA3 hardening — routes for help desk tickets and the allocation command (/api/v1/assets/tickets);
//                 the caller identity comes from the verified token, every write body is strictly validated
// AI Contribution: ~100% (generated; PA2 baseline + PA3 security changes)
// Human Modifications: none yet
// Human Verification Trail: [placeholder: reviewer / date / what was checked]
// Confidence: pending

import { Router } from 'express';
import { authOf } from '../middleware/authenticate.js';
import { allocateTicket } from '../services/allocationService.js';
import * as tickets from '../services/ticketService.js';
import {
  allocateTicketSchema,
  createTicketSchema,
  emptyBodySchema,
  ticketQuerySchema,
  updateTicketSchema,
  uuidParam,
} from '../validation/schemas.js';

export const ticketsRouter = Router();

const ticketId = uuidParam('ticket_id');

ticketsRouter.post('/', async (req, res) => {
  res.status(201).json(await tickets.createTicket(authOf(req), createTicketSchema.parse(req.body)));
});

ticketsRouter.get('/', async (req, res) => {
  res.json(await tickets.listTickets(authOf(req), ticketQuerySchema.parse(req.query)));
});

ticketsRouter.get('/:ticket_id', async (req, res) => {
  const { ticket_id } = ticketId.parse(req.params);
  res.json(await tickets.getTicket(authOf(req), ticket_id));
});

ticketsRouter.put('/:ticket_id', async (req, res) => {
  const { ticket_id } = ticketId.parse(req.params);
  res.json(await tickets.updateTicket(authOf(req), ticket_id, updateTicketSchema.parse(req.body)));
});

ticketsRouter.delete('/:ticket_id', async (req, res) => {
  const { ticket_id } = ticketId.parse(req.params);
  emptyBodySchema.parse(req.body);
  await tickets.deleteTicket(authOf(req), ticket_id);
  res.status(204).end();
});

ticketsRouter.post('/:ticket_id/allocate', async (req, res) => {
  const { ticket_id } = ticketId.parse(req.params);
  res.json(await allocateTicket(authOf(req), ticket_id, allocateTicketSchema.parse(req.body)));
});
