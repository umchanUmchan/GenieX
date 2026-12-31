use geniex_studio_lib::library::{store::Query,Library,Busy};
use std::{sync::Arc,path::PathBuf,io::BufRead,time::Instant};
#[tokio::main] async fn main(){
 let a:Vec<String>=std::env::args().collect(); // dir engine reader
 let lib=Arc::new(Library::open(a[1].as_ref(),PathBuf::from(&a[2]),PathBuf::from(&a[3]),Arc::new(|s,m|eprintln!("[{s}] {m}"))).unwrap());
 let busy:Busy=Arc::new(||false); tokio::spawn(lib.clone().run(busy));
 for l in std::io::stdin().lock().lines(){ let v:serde_json::Value=serde_json::from_str(&l.unwrap()).unwrap(); let t=Instant::now();
  let s=|k:&str|v[k].as_str().unwrap_or("").to_string();
  let r=match v["do"].as_str().unwrap(){
   "add"=>serde_json::json!(lib.add_folder(s("path").as_ref()).unwrap()),
   "look"=>{lib.look();serde_json::json!(null)}
   "status"=>serde_json::json!(lib.status().unwrap()),
   "search"=>serde_json::json!(lib.search(Query{question:s("question"),words:s("words"),before:s("before"),vector:None,path:v["path"].as_str().map(String::from),limit:v["limit"].as_u64().unwrap() as usize}).await.unwrap()),
   _=>panic!()};
  println!("{}",serde_json::json!({"ms":t.elapsed().as_millis() as u64,"r":r}));}
 let _=lib.embedder().close().await;
}
