export const label='真实 AI 未接入';
export class ClosedAIService { propose(){throw Error('REAL_SERVICE_CLOSED');} }
export class MockAI { propose(key){if(key!=='fixture:gradient')throw Error('UNKNOWN_FIXTURE');return 'fixture-gradient';} }
export function exercise(mode,key,previous){
 if(mode!=='mock')return {theme:previous,committed:false,realCalls:0,label};
 try{return {theme:new MockAI().propose(key),committed:true,realCalls:0,label};}
 catch{return {theme:'default',committed:false,realCalls:0,label};}
}
