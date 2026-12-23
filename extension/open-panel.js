// Resolve the window before the click so open() runs directly in the user gesture.
const pin=document.getElementById('pin');
function unavailable(){
  pin.textContent='Panel unavailable';
  pin.title='Reload the extension in a current version of Chrome.';
  pin.disabled=true;
}
if(chrome.sidePanel?.open && chrome.windows?.getCurrent){
  chrome.windows.getCurrent().then(({id})=>{
    pin.disabled=false;
    pin.onclick=async()=>{
      try{
        await chrome.sidePanel.open({windowId:id});
        if(location.pathname.endsWith('/popup.html'))window.close();
      }catch{
        pin.textContent='Retry panel';
        pin.title='Reload PACS Capture in chrome://extensions if the panel does not open.';
      }
    };
  }).catch(unavailable);
}else unavailable();
