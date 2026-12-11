// Project only the business rows for the selected view; UI separately allowlists fields.
export function businessRows(name,data){
  if(Array.isArray(data))return data;
  if(name==='post' && data?.post && typeof data.post==='object')
    return [data.post,...(Array.isArray(data.replies)?data.replies:[])];
  const key={orders:'orders',friends:'friends',chat:'friends',forum:'boards'}[name];
  if(key && Array.isArray(data?.[key]))return data[key];
  return [data];
}
