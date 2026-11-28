export const REQUIRED_MODULES=['liveness','deepfake','data_consistency','data_fabrication','velocity_analysis'];

export function assessOverall(modules,registry,required=REQUIRED_MODULES){
  const rows=required.map(id=>{
    const result=modules?.[id]?.result||null;
    return {id,name:registry.get(id)?.name||id.replaceAll('_',' '),result,
      executionStatus:modules?.[id]?.executionStatus||'unavailable'};
  });
  const complete=rows.filter(row=>row.result?.executionStatus==='completed');
  const missing=rows.filter(row=>!row.result||row.result.executionStatus!=='completed');
  const flagged=complete.filter(row=>['suspicious','failed'].includes(row.result.verificationStatus)||row.result.recommendedAction==='human_review');
  const uncertain=complete.filter(row=>!['passed','suspicious','failed'].includes(row.result.verificationStatus));
  const risks=complete.map(row=>row.result.riskScore).filter(Number.isInteger);
  const confidences=complete.map(row=>row.result.confidenceScore).filter(Number.isInteger);
  const decision=flagged.length?'human_review':missing.length||uncertain.length?'reverification_required':'approve';
  const reasons=[
    ...flagged.map(row=>`${row.name}: ${row.result.summary}`),
    ...uncertain.map(row=>`${row.name}: ${row.result.summary}`),
    ...missing.map(row=>`${row.name}: ${row.executionStatus==='error'?'check failed to run':'result is still needed'}.`)
  ];
  if(!reasons.length)reasons.push('All five required verification modules returned passing results.');
  return {decision,reasons,completedCount:complete.length,requiredCount:rows.length,
    riskScore:risks.length?Math.max(...risks):null,
    riskCoverage:risks.length,confidenceScore:confidences.length?Math.round(confidences.reduce((sum,value)=>sum+value,0)/confidences.length):null,
    confidenceCoverage:confidences.length,rows};
}
