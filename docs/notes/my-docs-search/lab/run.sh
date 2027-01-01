cd <work>/w/lab && <work>/GenieX/node_modules/.bin/vite build --config vc.mjs --ssr $1.ts --outDir out/$1 --logLevel error && node out/$1/$1.mjs "${@:2}"
