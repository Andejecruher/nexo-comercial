import { buildDefaultCommercialAiTemplate } from '../../ai/templates/default-commercial-ai.template';
import { CUSTOMER_SALES_TOOLS } from '../../ai/registry/commerce-tool.registry';

describe('tool-backed commercial prompts', () => {
  it('enables actual inventory and orders for both commercial topics without legacy catalog links', () => {
    const template = buildDefaultCommercialAiTemplate();
    for (const topic of template.topics.filter(({ purpose }) =>
      ['sales', 'information'].includes(purpose),
    )) {
      expect(topic.tools).toEqual(expect.arrayContaining([...CUSTOMER_SALES_TOOLS]));
      expect(topic.tools).not.toContain('searchCatalog');
      for (const tool of CUSTOMER_SALES_TOOLS) expect(topic.content).toContain(tool);
      expect(topic.content).toContain('confirmación explícita');
      expect(topic.content).toContain('UUIDs');
      expect(topic.content).toContain('in_stock_only');
      expect(topic.content).not.toMatch(/\$\s*\d/);
    }
  });

  it('keeps Jafra beauty advice in the demo, not in generic tenant prompts', () => {
    const generic = buildDefaultCommercialAiTemplate().topics[0].content;
    const demo = buildDefaultCommercialAiTemplate({ jafraDemo: true }).topics[0].content;
    expect(generic).not.toContain('asesora de belleza Jafra');
    expect(demo).toContain('asesora de belleza Jafra');
    expect(demo).toContain('sin promesas médicas');
    expect(demo).toContain('incluso en el siguiente mensaje');
    expect(demo).toContain('No pidas ni envíes el teléfono');
    expect(demo).toContain('si create_order devolvió el pedido creado en ese turno');
    expect(demo).not.toMatch(/899|599|Double Nature|Suero Facial/);
  });
});
