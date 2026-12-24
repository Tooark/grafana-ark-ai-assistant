import CopyWebpackPlugin from 'copy-webpack-plugin';
import type { Configuration } from 'webpack';
import baseConfig, { type Env } from './.config/webpack/webpack.config.ts';

/**
 * O Grafana compartilha o seu próprio react-dom/client com os plugins, mas o
 * scaffold não o lista. Incluir uma cópia no bundle falharia em tempo de
 * execução: o React se recusa a renderizar quando a versão dele difere da
 * versão do react-dom.
 *
 * O scaffold copia a LICENSE para o pacote, mas não o NOTICE, que a licença
 * Apache-2.0 pede para distribuir junto.
 */
const config = async (env: Env): Promise<Configuration> => {
  const base = await baseConfig(env);
  return {
    ...base,
    externals: [base.externals ?? []].flat().concat('react-dom/client'),
    plugins: [...(base.plugins ?? []), new CopyWebpackPlugin({ patterns: [{ from: '../NOTICE', to: '.' }] })],
  };
};

export default config;
