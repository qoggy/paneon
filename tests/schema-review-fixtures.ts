import type { SchemaReviewProps } from '../src/ui/schema-review/types';

export const tickets: SchemaReviewProps = {
  dialect: 'postgres',
  baseline: {
    ddl: `CREATE TABLE contacts (id bigint PRIMARY KEY);
CREATE TABLE tickets (
  id bigint PRIMARY KEY,
  contact_id bigint NOT NULL UNIQUE REFERENCES contacts(id),
  subject varchar(32) NOT NULL,
  status varchar(16) NOT NULL DEFAULT 'open',
  created_at timestamptz,
  internal_note varchar(128),
  legacy_tag varchar(16)
);
CREATE INDEX status_idx ON tickets (status);
CREATE TABLE legacy_ticket_logs (id bigint PRIMARY KEY, ticket_id bigint NOT NULL REFERENCES tickets(id));`,
  },
  proposed: {
    ddl: `CREATE TABLE contacts (id bigint PRIMARY KEY);
CREATE TABLE support_tickets (
  id bigint PRIMARY KEY,
  contact_id bigint NOT NULL REFERENCES contacts(id),
  subject varchar(64) NOT NULL,
  status varchar(16) DEFAULT 'open',
  created_at timestamptz NOT NULL DEFAULT now(),
  agent_note varchar(256),
  external_ref varchar(32)
);
CREATE INDEX ticket_status_idx ON support_tickets (status, created_at);
CREATE INDEX external_ref_idx ON support_tickets (external_ref);
CREATE TABLE ticket_events (id bigint PRIMARY KEY, ticket_id bigint NOT NULL REFERENCES support_tickets(id));`,
  },
  renames: [
    { kind: 'table', from: 'tickets', to: 'support_tickets' },
    { kind: 'column', from: 'tickets.internal_note', to: 'support_tickets.agent_note' },
    { kind: 'index', from: 'tickets.status_idx', to: 'support_tickets.ticket_status_idx' },
  ],
};

export const brokerage = {
  dialect: 'mysql',
  proposed: {
    ddl: `CREATE TABLE bank_account (
  id bigint unsigned NOT NULL AUTO_INCREMENT,
  bank_account_number varchar(64) COLLATE utf8mb4_bin NOT NULL COMMENT 'Brokerage account number',
  PRIMARY KEY (id),
  UNIQUE KEY uk_number (bank_account_number)
) DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE transaction_category (
  id bigint unsigned NOT NULL AUTO_INCREMENT,
  bank_account_number varchar(64) COLLATE utf8mb4_bin NOT NULL,
  ledger_type varchar(8) COLLATE utf8mb4_bin NOT NULL,
  market varchar(8) COLLATE utf8mb4_bin DEFAULT NULL,
  category_code varchar(64) COLLATE utf8mb4_bin NOT NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uk_ledger (bank_account_number, ledger_type, category_code),
  UNIQUE KEY uk_market (bank_account_number, market, category_code)
) DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;`,
    relations: [
      { from: 'transaction_category.bank_account_number', to: 'bank_account.bank_account_number' },
      { from: 'bank_account.bank_account_number', to: 'Brokerage platform.account_number' },
      { from: 'bank_account.bank_account_number', to: 'Clearing platform.account_number' },
    ],
  },
} satisfies SchemaReviewProps;

export const singleTable: SchemaReviewProps = {
  dialect: 'postgres',
  proposed: {
    ddl: `CREATE TABLE fulfillment_order (
  id bigint PRIMARY KEY,
  order_number varchar(32) NOT NULL UNIQUE,
  ${Array.from({ length: 28 }, (_, i) => `audit_field_${i + 1} varchar(120)`).join(',\n  ')}
);
CREATE INDEX order_number_idx ON fulfillment_order(order_number);`,
  },
};
