const { NxAppWebpackPlugin } = require('@nx/webpack/app-plugin');
const { join } = require('path');

module.exports = {
  output: {
    path: join(__dirname, '../../../dist/apps/luna-shopper-backend-harvester'),
    clean: true,
    ...(process.env.NODE_ENV !== 'production' && {
      devtoolModuleFilenameTemplate: '[absolute-resource-path]',
    }),
  },
  plugins: [
    new NxAppWebpackPlugin({
      target: 'node',
      compiler: 'tsc',
      main: './src/main.ts',
      tsConfig: './tsconfig.app.json',
      assets: ['./src/assets'],
      optimization: false,
      outputHashing: 'none',
      generatePackageJson: true,
      sourceMap: true,
    }),
    // The migration entry point (plan 0027, section 2.1), emitted as migrate.js
    // beside main.js so the chart's Job can run `node migrate.js` inside the
    // image. The harvester owns a database, so it needs one exactly like auth,
    // core and catalog do.
    //
    // generatePackageJson is false here: the entry above already writes the
    // pruned manifest, and two writers would race for the same file.
    new NxAppWebpackPlugin({
      target: 'node',
      compiler: 'tsc',
      main: './src/migrate.ts',
      outputFileName: 'migrate.js',
      tsConfig: './tsconfig.app.json',
      optimization: false,
      outputHashing: 'none',
      generatePackageJson: false,
    }),
    // The one off command of release task 0006 (plan 0244, section 7). A third
    // entry, for the same reason as the second: the task runs `node
    // kilo-pieces.js` inside the harvester pod, so it has to be in the image.
    new NxAppWebpackPlugin({
      target: 'node',
      compiler: 'tsc',
      main: './src/kilo-pieces.ts',
      outputFileName: 'kilo-pieces.js',
      tsConfig: './tsconfig.app.json',
      optimization: false,
      outputHashing: 'none',
      generatePackageJson: false,
    }),
    // The one off command of release task 0007 (plan 0271), for the same reason.
    new NxAppWebpackPlugin({
      target: 'node',
      compiler: 'tsc',
      main: './src/wash-sizes.ts',
      outputFileName: 'wash-sizes.js',
      tsConfig: './tsconfig.app.json',
      optimization: false,
      outputHashing: 'none',
      generatePackageJson: false,
    }),
    // The command of release task 0008 (plan 0272), for the same reason. It
    // stays after the task (D6): a later change of the size split ships a new
    // task directory that runs it again.
    new NxAppWebpackPlugin({
      target: 'node',
      compiler: 'tsc',
      main: './src/deza-keys.ts',
      outputFileName: 'deza-keys.js',
      tsConfig: './tsconfig.app.json',
      optimization: false,
      outputHashing: 'none',
      generatePackageJson: false,
    }),
    // The one off command of release task 0010 (plan 0284), for the same
    // reason: the task pipes its change file into `node audit-import.js`
    // inside the harvester pod.
    new NxAppWebpackPlugin({
      target: 'node',
      compiler: 'tsc',
      main: './src/audit-import.ts',
      outputFileName: 'audit-import.js',
      tsConfig: './tsconfig.app.json',
      optimization: false,
      outputHashing: 'none',
      generatePackageJson: false,
    }),
  ],
};
