import { allowNullInNullableEnums } from './openapi.js';

describe('allowNullInNullableEnums', () => {
  it('adds null to nullable enums anywhere in the document, once', () => {
    const document = {
      components: {
        schemas: {
          LocationResultDto: {
            properties: {
              flag: { type: 'string', nullable: true, enum: ['STALE', 'IMPLAUSIBLE_SPEED'] },
              tags: { type: 'array', items: { type: 'string', nullable: true, enum: ['A'] } },
            },
          },
        },
      },
      paths: {
        '/x': { get: { parameters: [{ schema: { nullable: true, enum: ['ON', 'OFF'] } }] } },
      },
    };

    allowNullInNullableEnums(document);
    allowNullInNullableEnums(document);

    const props = document.components.schemas.LocationResultDto.properties;
    expect(props.flag.enum).toEqual(['STALE', 'IMPLAUSIBLE_SPEED', null]);
    expect(props.tags.items.enum).toEqual(['A', null]);
    expect(document.paths['/x'].get.parameters[0]!.schema.enum).toEqual(['ON', 'OFF', null]);
  });

  it('leaves non-nullable enums and other schemas alone', () => {
    const strict = { type: 'string', enum: ['CASH', 'ONLINE'] };
    const plain = { type: 'string', nullable: true };

    allowNullInNullableEnums({ strict, plain });

    expect(strict.enum).toEqual(['CASH', 'ONLINE']);
    expect(plain).toEqual({ type: 'string', nullable: true });
  });
});
