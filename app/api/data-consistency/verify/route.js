import {readDocumentImage} from '../../../../lib/data-consistency/ocr.js';
import {compareWithService,analyzeWithService} from '../../../../lib/data-consistency/backend.js';
import sharp from 'sharp';

export const runtime='nodejs';
const DOC_TYPES=new Set(['aadhaar','pan','passport','mock_id']);
const clean=(value,max=300)=>typeof value==='string'&&value.length<=max?value.trim():null;

export async function POST(request){
  try{
    if(Number(request.headers.get('content-length'))>9*1024*1024)return Response.json({error:'Document image exceeds 8 MB.'},{status:413});
    const form=await request.formData();
    const file=form.get('file'),docType=form.get('docType');
    const applicationId=clean(form.get('applicationId'),100);
    const fullName=clean(form.get('fullName'));
    const dob=clean(form.get('dateOfBirth'),30);
    const idNumber=clean(form.get('documentNumber'),100);
    if(!DOC_TYPES.has(docType)||!applicationId||!fullName||!dob||!idNumber||!file||typeof file.arrayBuffer!=='function')
      return Response.json({error:'Complete the required applicant and document fields.'},{status:400});
    if(file.size>8*1024*1024||file.size<100)return Response.json({error:'Choose an image between 100 bytes and 8 MB.'},{status:400});
    const bytes=Buffer.from(await file.arrayBuffer());
    const jpeg=bytes[0]===0xff&&bytes[1]===0xd8&&bytes[2]===0xff;
    const png=bytes.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]));
    if(!(jpeg||png))return Response.json({error:'Only PNG and JPEG document images are supported.'},{status:400});
    let extraction;
    try{extraction=await readDocumentImage(bytes,docType);}catch{return Response.json({error:'Document text could not be read. Try a clearer image.'},{status:422});}
    if(!Object.keys(extraction.fields).length)return Response.json({error:'No usable document fields were read. Try a clearer image.'},{status:422});
    extraction.docType=docType;
    const ocr=Object.fromEntries(Object.entries(extraction.fields).filter(([,field])=>field.confidence!==null)
      .map(([key,field])=>[key,{value:field.value,confidence:field.confidence}]));
    const input={application_id:applicationId,applicant:{full_name:fullName,dob,gender:clean(form.get('gender'),50)||'',
      id_number:idNumber,address:clean(form.get('address'))||'',pin_code:clean(form.get('postalCode'),20)||''},
      document:{doc_type:docType,ocr}};
    let comparison;
    try{comparison=await compareWithService(input);}catch(error){return Response.json({error:error.message||'Comparison service is unavailable.'},{status:503});}
    let fabrication=null,fabricationError=null;
    try{
      const metadata=await sharp(bytes).metadata();
      const fieldBoxes=Object.fromEntries(Object.entries(extraction.fields).filter(([,field])=>field.bbox)
        .map(([field,{bbox}])=>[field,[bbox.x0,bbox.y0,bbox.x1-bbox.x0,bbox.y1-bbox.y0]]));
      fabrication=await analyzeWithService({image_b64:bytes.toString('base64'),ocr,
        field_boxes:fieldBoxes,box_space:[metadata.width,metadata.height],capture_source:'upload'});
    }catch(error){fabricationError=error.message||'Image fabrication analysis is unavailable.';}
    return Response.json({extraction,comparison,fabrication,fabricationError},{headers:{'Cache-Control':'no-store'}});
  }catch{return Response.json({error:'Document verification could not be completed.'},{status:400});}
}
