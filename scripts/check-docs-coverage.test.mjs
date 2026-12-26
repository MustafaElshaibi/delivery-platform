import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  duplicateApiClassNames,
  expandPath,
  missingFieldRules,
  missingRoutes,
  missingTables,
} from './check-docs-coverage.mjs';

const openapi = {
  paths: {
    '/api/v1/orders': { get: {}, post: {} },
    '/api/v1/orders/{orderId}/approve': { post: {} },
    '/api/v1/orders/{orderId}/reject': { post: {} },
  },
};

test('a route listed by a table row or a code span is found', () => {
  const doc = [
    '| GET / POST | `/orders?status` | notes |',
    '| POST | `/orders/:id/approve\\|reject` **(I)** | notes |',
  ].join('\n');
  assert.deepEqual(missingRoutes(openapi, doc), []);
  assert.deepEqual(
    missingRoutes(
      openapi,
      '`GET / POST /orders`, `POST /api/v1/orders/:id/approve` and `POST /orders/:id/reject`',
    ),
    [],
  );
});

test('a missing method or path is reported', () => {
  const doc = [
    '| GET | `/orders` | a `POST` without its path, then `/orders/:id/approve` in the notes |',
    '| POST | `/orders/:id/approve`, `/reject` | a relative path does not count |',
  ].join('\n');
  assert.deepEqual(missingRoutes(openapi, doc), [
    'POST /api/v1/orders',
    'POST /api/v1/orders/{orderId}/reject',
  ]);
});

test('optional parts expand, parameter names and queries are ignored', () => {
  assert.deepEqual(expandPath('/users/:userId/roles[/:role]?x=1'), [
    '/users/{}/roles/{}',
    '/users/{}/roles',
  ]);
});

test('a table must be named in backticks, under its mapped name', () => {
  const schema = [
    'model Order {',
    '  id String @id',
    '  @@map("orders")',
    '}',
    'model Legacy {',
    '  id String @id',
    '}',
  ].join('\n');
  assert.deepEqual(missingTables(schema, 'The orders of `Legacy`'), ['orders']);
  assert.deepEqual(missingTables(schema, '| `orders` | and `Legacy` |'), []);
});

test('a DTO class name declared twice is reported, exported or not', () => {
  const field = '  @ApiProperty() id!: string;';
  assert.deepEqual(
    duplicateApiClassNames([
      ['a.ts', `export class OkDto {\n${field}\n}\nclass Scope {\n${field}\n}`],
      ['b.ts', 'class OkDto {}\nexport class Scope {\n  @ApiPropertyOptional() id?: string;\n}'],
    ]),
    ['OkDto: a.ts, b.ts', 'Scope: a.ts, b.ts'],
  );
});

test('a query or controller class name declared twice is reported too', () => {
  assert.deepEqual(
    duplicateApiClassNames([
      ['a.ts', 'class RunsQuery {}\nexport class PayController {}'],
      ['b.ts', 'class RunsQuery {}\nexport class PayController {}'],
    ]),
    ['RunsQuery: a.ts, b.ts', 'PayController: a.ts, b.ts'],
  );
});

test('classes that are not part of the API may share a name', () => {
  assert.deepEqual(
    duplicateApiClassNames([
      ['a.ts', 'class Row {}\nexport class OneDto {}'],
      ['b.ts', 'class Row {}\nexport class TwoDto {}'],
    ]),
    [],
  );
});

test('a personal field is found only on a line that names its schema too', () => {
  const api = {
    components: {
      schemas: {
        MeDto: { properties: { phone: {}, displayName: {} } },
        PinDto: { properties: { pin: {} } },
      },
    },
  };
  assert.deepEqual(missingFieldRules(api, '| `MeDto` | `phone` | the account itself |\n`pin`'), [
    'PinDto.pin',
  ]);
  assert.deepEqual(missingFieldRules(api, '`MeDto` `phone`\n`PinDto` `pin`'), []);
});
