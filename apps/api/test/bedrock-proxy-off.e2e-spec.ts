import {
  FastifyAdapter,
  type NestFastifyApplication,
} from '@nestjs/platform-fastify';
import { Test } from '@nestjs/testing';
import { AppModule } from '../src/app.module.js';
import { configureApp } from '../src/app.setup.js';

vi.hoisted(() => {
  process.env.BEDROCK_PROXY_TOKEN = '';
});

describe('Bedrock proxy off (e2e)', () => {
  let app: NestFastifyApplication;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = moduleRef.createNestApplication<NestFastifyApplication>(
      new FastifyAdapter(),
    );
    configureApp(app);
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
  });

  afterAll(() => app.close());

  it('has no route when BEDROCK_PROXY_TOKEN is unset', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/bedrock/v1/messages',
      headers: { 'x-api-key': 'anything' },
      payload: { model: 'claude-haiku-5-5' },
    });
    expect(res.statusCode).toBe(404);
  });
});
