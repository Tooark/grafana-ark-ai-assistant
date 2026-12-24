// força o fuso horário para UTC para que os testes funcionem independentemente do fuso horário local
// em geral usado por snapshots, mas pode afetar testes específicos
process.env.TZ = 'UTC';

module.exports = {
  // Configuração do Jest fornecida pelo scaffolding do Grafana
  ...require('./.config/jest.config'),
  // O scheduler do React abre uma message port que nunca fecha, então a execução de um único arquivo de teste
  // ficaria travada.
  forceExit: true,
};
