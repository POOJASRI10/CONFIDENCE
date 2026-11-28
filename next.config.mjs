export default {
  serverExternalPackages:['tesseract.js','@tesseract.js-data/eng'],
  outputFileTracingIncludes:{'/api/data-consistency/verify':[
    './node_modules/tesseract.js/src/worker-script/node/**/*',
    './node_modules/tesseract.js-core/**/*',
    './node_modules/@tesseract.js-data/eng/4.0.0/eng.traineddata.gz'
  ]}
};
