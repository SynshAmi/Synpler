import path from 'node:path';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';

function replaceSlice(
  code: string,
  startMarker: string,
  endMarker: string,
  replacement: string,
): string {
  const startIdx = code.indexOf(startMarker);
  if (startIdx < 0) return code;
  const endIdx = code.indexOf(endMarker, startIdx);
  if (endIdx < 0) return code;
  return code.slice(0, startIdx) + replacement + code.slice(endIdx);
}

function essentiaCspSafePlugin(): Plugin {
  return {
    name: 'synpler-essentia-csp-safe',
    transform(code, id) {
      if (!id.replace(/\\/g, '/').includes('essentia-wasm.es.js')) return null;

      let out = code;
      out = replaceSlice(
        out,
        'function createNamedFunction(name,body){',
        'function extendError(baseErrorType,errorName){',
        'function createNamedFunction(name,body){name=makeLegalFunctionName(name);var fn=function(){return body.apply(this,arguments)};try{Object.defineProperty(fn,"name",{value:name})}catch(_e){}return fn}',
      );
      out = replaceSlice(
        out,
        'function embind__requireFunction(signature,rawFunction){',
        'var UnboundTypeError=undefined;',
        'function embind__requireFunction(signature,rawFunction){signature=readLatin1String(signature);function makeDynCaller(dynCall){var arity=Math.max(0,signature.length-1);return function(){var callArgs=[rawFunction];for(var i=0;i<arity;++i){callArgs.push(arguments[i])}return dynCall.apply(undefined,callArgs)}}var dc=Module["dynCall_"+signature];var fp=makeDynCaller(dc);if(typeof fp!=="function"){throwBindingError("unknown function pointer with signature "+signature+": "+rawFunction)}return fp}',
      );
      out = replaceSlice(
        out,
        'function craftInvokerFunction(humanName,argTypes,classType,cppInvokerFunc,cppTargetFunc){',
        'function __embind_register_class_function(',
        'function craftInvokerFunction(humanName,argTypes,classType,cppInvokerFunc,cppTargetFunc){var argCount=argTypes.length;if(argCount<2){throwBindingError("argTypes array size mismatch! Must at least get return value and \'this\' types!")}var isClassMethodFunc=argTypes[1]!==null&&classType!==null;var needsDestructorStack=false;for(var i=1;i<argTypes.length;++i){if(argTypes[i]!==null&&argTypes[i].destructorFunction===undefined){needsDestructorStack=true;break}}var returns=argTypes[0].name!=="void";var expectedArgs=argCount-2;return function(){if(arguments.length!==expectedArgs){throwBindingError("function "+humanName+" called with "+arguments.length+" arguments, expected "+expectedArgs+" args!")}var destructors=needsDestructorStack?[]:null;var dtorStack=needsDestructorStack?destructors:null;var callArgs=[cppTargetFunc];if(isClassMethodFunc){callArgs.push(argTypes[1].toWireType(dtorStack,this))}var wiredArgs=[];for(var i=0;i<expectedArgs;++i){var w=argTypes[i+2].toWireType(dtorStack,arguments[i]);wiredArgs.push(w);callArgs.push(w)}var rv=cppInvokerFunc.apply(null,callArgs);if(needsDestructorStack){runDestructors(destructors)}else{if(isClassMethodFunc&&argTypes[1].destructorFunction!==null){argTypes[1].destructorFunction(callArgs[1])}for(var j=0;j<expectedArgs;++j){if(argTypes[j+2].destructorFunction!==null){argTypes[j+2].destructorFunction(wiredArgs[j])}}}if(returns){return argTypes[0].fromWireType(rv)}}}',
      );
      out = replaceSlice(
        out,
        'function emval_get_global(){',
        'function __emval_get_global(',
        'function emval_get_global(){return typeof globalThis==="object"?globalThis:self}',
      );
      out = replaceSlice(
        out,
        'function __emval_get_method_caller(argCount,argTypes){',
        'function __emval_get_module_property(',
        'function __emval_get_method_caller(argCount,argTypes){var types=__emval_lookupTypes(argCount,argTypes);var retType=types[0];var invokerFunction=function(handle,name,destructors,args){var offset=0;var callArgs=[];for(var i=0;i<argCount-1;++i){callArgs.push(types[1+i].readValueFromPointer(args+offset));offset+=types[i+1]["argPackAdvance"]}var rv=handle[name].apply(handle,callArgs);for(var j=0;j<argCount-1;++j){if(types[j+1]["deleteObject"]){types[j+1].deleteObject(callArgs[j])}}if(!retType.isVoid){return retType.toWireType(destructors,rv)}};return __emval_addMethodCaller(invokerFunction)}',
      );
      out = replaceSlice(
        out,
        'function craftEmvalAllocator(argCount){',
        'var emval_newers={};',
        'function craftEmvalAllocator(argCount){return function(constructor,argTypes,args){var cArgs=[null];for(var i=0;i<argCount;++i){var argType=requireRegisteredType(Module["HEAP32"][(argTypes>>>2)+i],"parameter "+i);cArgs.push(argType.readValueFromPointer(args));args+=argType["argPackAdvance"]}var boundCtor=Function.prototype.bind.apply(constructor,cArgs);return __emval_register(new boundCtor())}}',
      );
      return out === code ? null : { code: out, map: null };
    },
  };
}

export default defineConfig({
  base: './',
  plugins: [react(), essentiaCspSafePlugin()],
  optimizeDeps: {
    include: ['@breezystack/lamejs', 'fflate', 'comlink', '@spotify/basic-pitch', '@tensorflow/tfjs'],
    exclude: ['signalsmith-stretch'],
  },
  server: {
    port: 5173,
    strictPort: true,
  },
  worker: {
    format: 'es',
    plugins: () => [essentiaCspSafePlugin()],
  },
  build: {
    rollupOptions: {
      input: {
        main: path.resolve(__dirname, 'index.html'),
        editor: path.resolve(__dirname, 'editor.html'),
      },
    },
  },
});
