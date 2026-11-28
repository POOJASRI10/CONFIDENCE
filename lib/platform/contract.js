import Ajv from 'ajv';
import addFormats from 'ajv-formats';
import schema from '../../schemas/verification-module-result.schema.json' with { type: 'json' };

const ajv=new Ajv({allErrors:true,strict:false});
addFormats(ajv);
const validateSchema=ajv.compile(schema);

export function validateModuleResult(result, context, registry) {
  const errors=[];
  if (!validateSchema(result)) errors.push(...validateSchema.errors.map(e=>`${e.instancePath || '/'} ${e.message}`));
  if (result?.sessionId !== context.sessionId) errors.push('sessionId does not match the active session');
  if (result?.applicationId !== context.applicationId) errors.push('applicationId does not match the active application');
  const descriptor=registry.get(result?.moduleId);
  if (!descriptor) errors.push('moduleId is not registered');
  else if (descriptor.version !== result.moduleVersion) errors.push('moduleVersion does not match the registry');
  if (result?.executionStatus === 'completed' && result?.verificationStatus === 'not_evaluated') errors.push('completed module cannot be not_evaluated');
  if (['unavailable','not_applicable','not_evaluated','inconclusive'].includes(result?.verificationStatus) && result?.riskScore !== null) errors.push('unevaluated riskScore must be null');
  return { valid: errors.length===0, errors };
}
